import type { ORModelResponse } from '../types/api-responses.js';
import { DEFAULT_ALLOWED_HOSTS } from '../core/http-policy.js';
import { validateORModelsPayload } from '../core/validators.js';
import { BaseClient, type BaseClientConfig } from './base-client.js';
import { APIError, getErrorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface ORClientConfig extends Omit<BaseClientConfig, 'headers'> {
  apiKey?: string; // Optional - /models endpoint is public
}

interface ORInFlightRecord {
  readonly id: symbol;
  readonly promise: Promise<ORModelResponse[]>;
  readonly epoch: number;
  readonly abortController: AbortController;
  activeWaiters: number;
  settled: boolean;
}

/**
 * Client for OpenRouter API.
 * Fallback data source with broader model coverage, single-flight coalescing,
 * per-caller abort isolation, epoch-guarded internal caching, and strict payload validation.
 */
export class OpenRouterClient extends BaseClient {
  private modelsCache: ORModelResponse[] | null = null;
  private lastFetch = 0;
  private cacheEpoch = 0;
  private inFlight: ORInFlightRecord | null = null;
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
   * Fetch all available models with single-flight coalescing, epoch checking,
   * caller-abort isolation, and stale fallback.
   */
  async getModels(forceRefresh = false, signal?: AbortSignal): Promise<ORModelResponse[]> {
    if (signal?.aborted) {
      throw new APIError('Request aborted by caller', undefined, 'openrouter', false);
    }

    const cacheAge = this.clock() - this.lastFetch;
    const cacheValid = cacheAge < this.cacheValidityMs;

    if (this.modelsCache && cacheValid && !forceRefresh) {
      logger.debug('Using cached OR models', { count: this.modelsCache.length });
      return this.modelsCache;
    }

    if (this.inFlight && this.inFlight.epoch === this.cacheEpoch) {
      return this.attachCallerToFlight(this.inFlight, signal);
    }

    const startEpoch = this.cacheEpoch;
    const flightId = Symbol('or_inflight');
    const abortController = new AbortController();

    let resolveFlight!: (value: ORModelResponse[]) => void;
    let rejectFlight!: (reason?: unknown) => void;
    const flightPromise = new Promise<ORModelResponse[]>((resolve, reject) => {
      resolveFlight = resolve;
      rejectFlight = reject;
    });
    flightPromise.catch(() => undefined);

    const flightRecord: ORInFlightRecord = {
      id: flightId,
      promise: flightPromise,
      epoch: startEpoch,
      abortController,
      activeWaiters: 0,
      settled: false,
    };

    // Register BEFORE invoking fetchValidated so sync throws can never poison inFlight
    this.inFlight = flightRecord;
    const callerPromise = this.attachCallerToFlight(flightRecord, signal);

    void (async () => {
      try {
        const models = await this.fetchValidated('/models', validateORModelsPayload, {
          signal: abortController.signal,
        });
        if (!abortController.signal.aborted && this.cacheEpoch === startEpoch) {
          this.modelsCache = models;
          this.lastFetch = this.clock();
        }
        logger.info('Fetched models from OpenRouter', { count: models.length });
        resolveFlight(models);
      } catch (error) {
        this.handleError(error, 'getModels');

        if (!abortController.signal.aborted && this.cacheEpoch === startEpoch && this.modelsCache) {
          logger.warn('Returning stale OpenRouter cache due to error');
          resolveFlight(this.modelsCache);
        } else {
          rejectFlight(error);
        }
      } finally {
        flightRecord.settled = true;
        if (this.inFlight?.id === flightId) {
          this.inFlight = null;
        }
      }
    })();

    return callerPromise;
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
   * Clear internal cache, bump epoch, and detach any superseded in-flight fetch so
   * post-invalidation callers start a fresh request rather than joining a stale one.
   */
  clearCache(): void {
    this.cacheEpoch++;
    this.modelsCache = null;
    this.lastFetch = 0;
    this.inFlight = null;
  }

  private attachCallerToFlight(
    flight: ORInFlightRecord,
    signal?: AbortSignal
  ): Promise<ORModelResponse[]> {
    if (signal?.aborted) {
      return Promise.reject(
        new APIError('Request aborted by caller', undefined, 'openrouter', false)
      );
    }

    flight.activeWaiters++;
    let released = false;
    const releaseWaiter = (abortedByCaller: boolean) => {
      if (released) {
        return;
      }
      released = true;
      flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);
      if (abortedByCaller && flight.activeWaiters === 0 && !flight.settled) {
        flight.abortController.abort();
      }
    };

    if (!signal) {
      return flight.promise.finally(() => {
        releaseWaiter(false);
      });
    }

    return new Promise<ORModelResponse[]>((resolve, reject) => {
      const onAbort = () => {
        releaseWaiter(true);
        reject(new APIError('Request aborted by caller', undefined, 'openrouter', false));
      };

      if (signal.aborted) {
        onAbort();
        return;
      }

      signal.addEventListener('abort', onAbort, { once: true });

      flight.promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          releaseWaiter(false);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          releaseWaiter(false);
          reject(error);
        }
      );
    });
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
