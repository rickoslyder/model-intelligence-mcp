import type { AAModelResponse } from '../types/api-responses.js';
import { DEFAULT_ALLOWED_HOSTS } from '../core/http-policy.js';
import { validateAAModelsPayload } from '../core/validators.js';
import { BaseClient, type BaseClientConfig } from './base-client.js';
import { RateLimiter, type RateLimiterConfig } from '../utils/rate-limiter.js';
import { APIError, RateLimitError, getErrorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface AAClientConfig extends Omit<BaseClientConfig, 'headers'> {
  apiKey: string;
  rateLimitConfig?: RateLimiterConfig;
}

/**
 * Client for Artificial Analysis API.
 * Primary data source for model benchmarks and performance data.
 */
export class ArtificialAnalysisClient extends BaseClient {
  private readonly rateLimiter: RateLimiter;

  constructor(config: AAClientConfig) {
    super({
      ...config,
      allowedHosts: config.allowedHosts ?? DEFAULT_ALLOWED_HOSTS.artificialAnalysis,
      secretsToRedact: [config.apiKey, ...(config.secretsToRedact ?? [])],
      headers: {
        'x-api-key': config.apiKey,
      },
    });

    this.rateLimiter = new RateLimiter(
      config.rateLimitConfig ?? {
        maxRequests: 1000,
        windowMs: 24 * 60 * 60 * 1000,
        warningThreshold: 900,
        now: config.now,
      }
    );
  }

  /**
   * Fetch all models from Artificial Analysis with strict payload validation.
   *
   * Rate-limit accounting: charges 1 unit for the initial request and 1 additional unit
   * before each BaseClient retry attempt (`onRetryAttempt`) so retried HTTP requests
   * never silently exceed the configured daily AA request budget.
   */
  async getModels(signal?: AbortSignal): Promise<AAModelResponse[]> {
    this.checkRateLimit();

    try {
      const models = await this.fetchValidated(
        '/data/llms/models',
        validateAAModelsPayload,
        {
          signal,
          onRetryAttempt: () => this.checkRateLimit(),
        }
      );
      logger.info('Fetched models from AA', { count: models.length });
      return models;
    } catch (error) {
      this.handleError(error, 'getModels');
      throw error;
    }
  }

  /**
   * Fetch a single model by slug without double-charging the rate limiter.
   */
  async getModel(slug: string, signal?: AbortSignal): Promise<AAModelResponse | null> {
    try {
      const models = await this.getModels(signal);
      return models.find((m) => m.slug === slug) ?? null;
    } catch (error) {
      this.handleError(error, 'getModel');
      throw error;
    }
  }

  /**
   * Get current rate limit status.
   */
  getRateLimitStatus() {
    return this.rateLimiter.getStatus();
  }

  /**
   * Check if we can make a request without exceeding rate limit.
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

  private handleError(error: unknown, operation: string): void {
    if (error instanceof APIError) {
      error.source = 'artificial_analysis';
      logger.error(`AA API error in ${operation}`, {
        status: error.statusCode,
        message: error.message,
      });
    } else {
      logger.error(`AA client error in ${operation}`, {
        message: getErrorMessage(error),
      });
    }
  }
}
