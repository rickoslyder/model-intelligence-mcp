import { RateLimitError } from './errors.js';
import { logger } from './logger.js';

export interface RateLimiterConfig {
  maxRequests: number;
  windowMs: number;
  warningThreshold?: number;
}

export interface RateLimitStatus {
  remaining: number;
  resetsAt: Date;
  usedToday: number;
}

/**
 * Sliding window rate limiter for API request throttling
 */
export class RateLimiter {
  private requests: number[] = [];
  private config: RateLimiterConfig;

  constructor(config: RateLimiterConfig) {
    this.config = {
      ...config,
      warningThreshold: config.warningThreshold ?? Math.floor(config.maxRequests * 0.9),
    };
  }

  /**
   * Acquire permission to make a request.
   * Throws RateLimitError if limit exceeded.
   */
  acquire(): void {
    const now = Date.now();
    const windowStart = now - this.config.windowMs;

    // Remove expired requests
    this.requests = this.requests.filter((t) => t > windowStart);

    if (this.requests.length >= this.config.maxRequests) {
      const oldestRequest = this.requests[0];
      const waitTimeMs = oldestRequest + this.config.windowMs - now;
      const waitTimeSec = Math.ceil(waitTimeMs / 1000);

      throw new RateLimitError(
        `Rate limit exceeded. Reset in ${formatDuration(waitTimeMs)}`,
        waitTimeSec
      );
    }

    // Warn if approaching limit
    if (this.requests.length >= this.config.warningThreshold!) {
      logger.warn('Approaching rate limit', {
        used: this.requests.length,
        max: this.config.maxRequests,
        remaining: this.config.maxRequests - this.requests.length,
      });
    }

    this.requests.push(now);
  }

  /**
   * Get current rate limit status
   */
  getStatus(): RateLimitStatus {
    const now = Date.now();
    const windowStart = now - this.config.windowMs;
    this.requests = this.requests.filter((t) => t > windowStart);

    const oldestRequest = this.requests[0];
    const resetsAt = oldestRequest
      ? new Date(oldestRequest + this.config.windowMs)
      : new Date(now + this.config.windowMs);

    return {
      remaining: this.config.maxRequests - this.requests.length,
      resetsAt,
      usedToday: this.requests.length,
    };
  }

  /**
   * Check if a request can be made without throwing
   */
  canAcquire(): boolean {
    const now = Date.now();
    const windowStart = now - this.config.windowMs;
    const validRequests = this.requests.filter((t) => t > windowStart);
    return validRequests.length < this.config.maxRequests;
  }

  /**
   * Reset the rate limiter (for testing)
   */
  reset(): void {
    this.requests = [];
  }
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) {
    return `${hours}h ${minutes % 60}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  }
  return `${seconds}s`;
}
