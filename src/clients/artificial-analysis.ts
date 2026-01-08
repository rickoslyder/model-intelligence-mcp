import type { AAModelResponse } from '../types/api-responses.js';
import { BaseClient, type BaseClientConfig } from './base-client.js';
import { RateLimiter, type RateLimiterConfig } from '../utils/rate-limiter.js';
import { APIError, RateLimitError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface AAClientConfig extends Omit<BaseClientConfig, 'headers'> {
  apiKey: string;
  rateLimitConfig?: RateLimiterConfig;
}

/**
 * Client for Artificial Analysis API
 * Primary data source for model benchmarks and performance data
 */
export class ArtificialAnalysisClient extends BaseClient {
  private rateLimiter: RateLimiter;
  private apiKey: string;

  constructor(config: AAClientConfig) {
    super({
      ...config,
      headers: {
        'x-api-key': config.apiKey,
      },
    });

    this.apiKey = config.apiKey;
    this.rateLimiter = new RateLimiter(
      config.rateLimitConfig ?? {
        maxRequests: 1000,
        windowMs: 24 * 60 * 60 * 1000, // 24 hours
        warningThreshold: 900,
      }
    );
  }

  /**
   * Fetch all models from Artificial Analysis
   */
  async getModels(): Promise<AAModelResponse[]> {
    this.checkRateLimit();

    try {
      const response = await this.fetchWithRetry<{ status: number; data: AAModelResponse[] }>('/data/llms/models');
      logger.info('Fetched models from AA', { count: response.data?.length ?? 0 });
      return response.data ?? [];
    } catch (error) {
      this.handleError(error as Error, 'getModels');
      throw error;
    }
  }

  /**
   * Fetch a single model by slug
   * Note: AA API uses slugs as identifiers in URLs
   */
  async getModel(slug: string): Promise<AAModelResponse | null> {
    this.checkRateLimit();

    try {
      // AA API may not have a single-model endpoint, so we fetch all and filter
      const models = await this.getModels();
      return models.find(m => m.slug === slug) ?? null;
    } catch (error) {
      this.handleError(error as Error, 'getModel');
      throw error;
    }
  }

  /**
   * Get current rate limit status
   */
  getRateLimitStatus() {
    return this.rateLimiter.getStatus();
  }

  /**
   * Check if we can make a request without exceeding rate limit
   */
  canMakeRequest(): boolean {
    return this.rateLimiter.canAcquire();
  }

  private checkRateLimit(): void {
    try {
      this.rateLimiter.acquire();
    } catch (error) {
      if (error instanceof RateLimitError) {
        logger.warn('AA API rate limit reached', {
          retryAfter: error.retryAfter,
        });
      }
      throw error;
    }
  }

  private handleError(error: Error, operation: string): void {
    if (error instanceof APIError) {
      error.source = 'artificial_analysis';
      logger.error(`AA API error in ${operation}`, {
        status: error.statusCode,
        message: error.message,
      });
    } else {
      logger.error(`AA client error in ${operation}`, {
        message: error.message,
      });
    }
  }
}
