import type { ORModelResponse } from '../types/api-responses.js';
import { DEFAULT_ALLOWED_HOSTS } from '../core/http-policy.js';
import { validateORModelsPayload } from '../core/validators.js';
import { BaseClient, type BaseClientConfig } from './base-client.js';
import { APIError, getErrorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface ORClientConfig extends Omit<BaseClientConfig, 'headers'> {
  apiKey?: string; // Optional - /models endpoint is public
}

/**
 * Client for OpenRouter API.
 * Fallback data source with broader model coverage, single-flight coalescing,
 * epoch-guarded internal caching, and strict payload validation.
 */
export class OpenRouterClient extends BaseClient {
  private modelsCache: ORModelResponse[] | null = null;
  private lastFetch = 0;
  private cacheEpoch = 0;
  private inFlight: { readonly id: symbol; readonly promise: Promise<ORModelResponse[]> } | null =
    null;
  private readonly cacheValidityMs = 60 * 60 * 1000; // 1 hour
  private readonly clock: () => number;

  constructor(config: ORClientConfig) {
    const headers: Record<string, string> = {
      'HTTP-Referer': 'https://github.com/model-intelligence-mcp',
      'X-Title': 'Model Intelligence MCP',
    };
    const secrets: string[] = [...(config.secretsToRedact ?? [])];
    if (config.apiKey) {
      headers['Authorization'] = `Bearer ${config.apiKey}`;
      secrets.push(config.apiKey);
    }

    super({
      ...config,
      allowedHosts: config.allowedHosts ?? DEFAULT_ALLOWED_HOSTS.openRouter,
      secretsToRedact: secrets,
      headers,
    });

    this.clock = config.now ?? (() => Date.now());
  }

  /**
   * Fetch all available models with single-flight coalescing and stale fallback.
   */
  async getModels(forceRefresh = false, signal?: AbortSignal): Promise<ORModelResponse[]> {
    const cacheAge = this.clock() - this.lastFetch;
    const cacheValid = cacheAge < this.cacheValidityMs;

    if (this.modelsCache && cacheValid && !forceRefresh) {
      logger.debug('Using cached OR models', { count: this.modelsCache.length });
      return this.modelsCache;
    }

    if (this.inFlight) {
      return this.inFlight.promise;
    }

    const startEpoch = this.cacheEpoch;
    const flightId = Symbol('or_inflight');
    const requestPromise = (async (): Promise<ORModelResponse[]> => {
      try {
        const models = await this.fetchValidated('/models', validateORModelsPayload, { signal });
        if (this.cacheEpoch === startEpoch) {
          this.modelsCache = models;
          this.lastFetch = this.clock();
        }
        logger.info('Fetched models from OpenRouter', { count: models.length });
        return models;
      } catch (error) {
        this.handleError(error, 'getModels');

        if (this.cacheEpoch === startEpoch && this.modelsCache) {
          logger.warn('Returning stale OpenRouter cache due to error');
          return this.modelsCache;
        }

        throw error;
      } finally {
        if (this.inFlight?.id === flightId) {
          this.inFlight = null;
        }
      }
    })();

    this.inFlight = { id: flightId, promise: requestPromise };
    return requestPromise;
  }

  /**
   * Get a single model by ID.
   */
  async getModel(id: string): Promise<ORModelResponse | null> {
    const models = await this.getModels();
    return models.find((m) => m.id === id) ?? null;
  }

  /**
   * Search models by partial name or provider.
   */
  async searchModels(query: string): Promise<ORModelResponse[]> {
    const models = await this.getModels();
    const lowerQuery = query.toLowerCase();

    return models.filter(
      (m) =>
        m.id.toLowerCase().includes(lowerQuery) ||
        m.name.toLowerCase().includes(lowerQuery)
    );
  }

  /**
   * Get models by provider.
   */
  async getModelsByProvider(provider: string): Promise<ORModelResponse[]> {
    const models = await this.getModels();
    const lowerProvider = provider.toLowerCase();

    return models.filter((m) => m.id.toLowerCase().startsWith(`${lowerProvider}/`));
  }

  /**
   * Check if internal cache is valid.
   */
  isCacheValid(): boolean {
    if (!this.modelsCache) return false;
    return this.clock() - this.lastFetch < this.cacheValidityMs;
  }

  /**
   * Clear internal cache and bump epoch to prevent stale in-flight writeback.
   */
  clearCache(): void {
    this.cacheEpoch++;
    this.modelsCache = null;
    this.lastFetch = 0;
  }

  private handleError(error: unknown, operation: string): void {
    if (error instanceof APIError) {
      error.source = 'openrouter';
      logger.error(`OpenRouter API error in ${operation}`, {
        status: error.statusCode,
        message: error.message,
      });
    } else {
      logger.error(`OpenRouter client error in ${operation}`, {
        message: getErrorMessage(error),
      });
    }
  }
}
