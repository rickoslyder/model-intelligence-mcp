import type { ORModelResponse, ORModelsListResponse } from '../types/api-responses.js';
import { BaseClient, type BaseClientConfig } from './base-client.js';
import { APIError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface ORClientConfig extends Omit<BaseClientConfig, 'headers'> {
  apiKey?: string; // Optional - /models endpoint is public
}

/**
 * Client for OpenRouter API
 * Fallback data source with broader model coverage
 */
export class OpenRouterClient extends BaseClient {
  // Internal cache for models list (refreshed hourly)
  private modelsCache: ORModelResponse[] | null = null;
  private lastFetch: number = 0;
  private readonly cacheValidityMs = 60 * 60 * 1000; // 1 hour

  constructor(config: ORClientConfig) {
    const headers: Record<string, string> = {};
    if (config.apiKey) {
      headers['Authorization'] = `Bearer ${config.apiKey}`;
    }
    // OpenRouter recommends including these headers
    headers['HTTP-Referer'] = 'https://github.com/model-intelligence-mcp';
    headers['X-Title'] = 'Model Intelligence MCP';

    super({
      ...config,
      headers,
    });
  }

  /**
   * Fetch all available models
   * Uses internal caching to minimize API calls
   */
  async getModels(forceRefresh = false): Promise<ORModelResponse[]> {
    const cacheAge = Date.now() - this.lastFetch;
    const cacheValid = cacheAge < this.cacheValidityMs;

    if (this.modelsCache && cacheValid && !forceRefresh) {
      logger.debug('Using cached OR models', { count: this.modelsCache.length });
      return this.modelsCache;
    }

    try {
      const response = await this.fetchWithRetry<ORModelsListResponse>('/models');
      this.modelsCache = response.data ?? [];
      this.lastFetch = Date.now();

      logger.info('Fetched models from OpenRouter', { count: this.modelsCache.length });
      return this.modelsCache;
    } catch (error) {
      this.handleError(error as Error, 'getModels');

      // Return stale cache if available
      if (this.modelsCache) {
        logger.warn('Returning stale OpenRouter cache due to error');
        return this.modelsCache;
      }

      throw error;
    }
  }

  /**
   * Get a single model by ID
   */
  async getModel(id: string): Promise<ORModelResponse | null> {
    const models = await this.getModels();
    return models.find((m) => m.id === id) ?? null;
  }

  /**
   * Search models by partial name or provider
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
   * Get models by provider
   */
  async getModelsByProvider(provider: string): Promise<ORModelResponse[]> {
    const models = await this.getModels();
    const lowerProvider = provider.toLowerCase();

    return models.filter((m) => m.id.toLowerCase().startsWith(`${lowerProvider}/`));
  }

  /**
   * Check if internal cache is valid
   */
  isCacheValid(): boolean {
    if (!this.modelsCache) return false;
    return Date.now() - this.lastFetch < this.cacheValidityMs;
  }

  /**
   * Clear internal cache
   */
  clearCache(): void {
    this.modelsCache = null;
    this.lastFetch = 0;
  }

  private handleError(error: Error, operation: string): void {
    if (error instanceof APIError) {
      error.source = 'openrouter';
      logger.error(`OpenRouter API error in ${operation}`, {
        status: error.statusCode,
        message: error.message,
      });
    } else {
      logger.error(`OpenRouter client error in ${operation}`, {
        message: error.message,
      });
    }
  }
}
