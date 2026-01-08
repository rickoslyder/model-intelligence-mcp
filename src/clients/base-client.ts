import { APIError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface BaseClientConfig {
  baseUrl: string;
  timeout: number;
  maxRetries: number;
  headers?: Record<string, string>;
}

interface FetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  timeout?: number;
}

/**
 * Base HTTP client with retry logic and error handling
 */
export class BaseClient {
  protected config: BaseClientConfig;

  constructor(config: BaseClientConfig) {
    this.config = config;
  }

  /**
   * Make a fetch request with retry logic
   */
  protected async fetchWithRetry<T>(
    endpoint: string,
    options: FetchOptions = {}
  ): Promise<T> {
    const url = `${this.config.baseUrl}${endpoint}`;
    const timeout = options.timeout ?? this.config.timeout;

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      try {
        const response = await this.fetchWithTimeout(url, {
          method: options.method || 'GET',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            ...this.config.headers,
            ...options.headers,
          },
          body: options.body ? JSON.stringify(options.body) : undefined,
        }, timeout);

        if (!response.ok) {
          // Don't retry 4xx errors (except 429)
          if (response.status >= 400 && response.status < 500 && response.status !== 429) {
            throw new APIError(
              `API error: ${response.status} ${response.statusText}`,
              response.status
            );
          }

          // Retry 5xx and 429 errors
          if (attempt < this.config.maxRetries) {
            const delay = this.getRetryDelay(attempt, response.status === 429);
            logger.debug('Retrying request', {
              url,
              attempt: attempt + 1,
              status: response.status,
              delay,
            });
            await this.sleep(delay);
            continue;
          }

          throw new APIError(
            `API error: ${response.status} ${response.statusText}`,
            response.status
          );
        }

        return await response.json();
      } catch (error) {
        lastError = error as Error;

        // Don't retry client errors
        if (error instanceof APIError && error.statusCode && error.statusCode < 500) {
          throw error;
        }

        // Retry on network errors
        if (attempt < this.config.maxRetries) {
          const delay = this.getRetryDelay(attempt, false);
          logger.debug('Retrying request after error', {
            url,
            attempt: attempt + 1,
            error: (error as Error).message,
            delay,
          });
          await this.sleep(delay);
        }
      }
    }

    throw lastError ?? new APIError('Request failed after retries');
  }

  /**
   * Fetch with timeout using AbortController
   */
  private async fetchWithTimeout(
    url: string,
    options: RequestInit,
    timeout: number
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      return response;
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        throw new APIError(`Request timed out after ${timeout}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Calculate retry delay with exponential backoff
   */
  private getRetryDelay(attempt: number, isRateLimited: boolean): number {
    // For rate limits, use longer delays
    if (isRateLimited) {
      return Math.min(60000, 5000 * Math.pow(2, attempt));
    }
    // Exponential backoff: 1s, 2s, 4s, etc.
    return Math.min(30000, 1000 * Math.pow(2, attempt));
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
