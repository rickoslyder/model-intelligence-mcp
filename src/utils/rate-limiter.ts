import { RateLimitError } from './errors.js';
import { logger } from './logger.js';

export interface RateLimiterConfig {
  maxRequests: number;
  windowMs: number;
  warningThreshold?: number;
  initialUsedCount?: number;
  now?: () => number;
}

export interface RateLimitStatus {
  remaining: number;
  resetsAt: Date;
  usedToday: number;
}

/**
 * Sliding window rate limiter for API request throttling with injectable clock.
 */
export class RateLimiter {
  private requests: number[] = [];
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly warningThreshold: number;
  private readonly now: () => number;

  constructor(config: RateLimiterConfig) {
    this.maxRequests = Math.max(1, Math.floor(config.maxRequests));
    this.windowMs = Math.max(1, Math.floor(config.windowMs));
    this.warningThreshold =
      config.warningThreshold ?? Math.floor(this.maxRequests * 0.9);
    this.now = config.now ?? (() => Date.now());

    // Hydrate persisted daily usage count if provided so restarts respect daily quota
    if (
      typeof config.initialUsedCount === 'number' &&
      Number.isFinite(config.initialUsedCount) &&
      config.initialUsedCount > 0
    ) {
      const hydrated = Math.min(this.maxRequests, Math.floor(config.initialUsedCount));
      const ts = this.now();
      for (let i = 0; i < hydrated; i++) {
        this.requests.push(ts);
      }
    }
  }

  /**
   * Acquire permission to make a request.
   * Throws RateLimitError if limit exceeded.
   */
  acquire(): void {
    const now = this.now();
    this.pruneExpired(now);

    if (this.requests.length >= this.maxRequests) {
      const oldestRequest = this.requests[0];
      const waitTimeMs = Math.max(1, oldestRequest + this.windowMs - now);
      const waitTimeSec = Math.ceil(waitTimeMs / 1000);

      throw new RateLimitError(
        `Rate limit exceeded. Reset in ${formatDuration(waitTimeMs)}`,
        waitTimeSec
      );
    }

    if (this.requests.length >= this.warningThreshold) {
      logger.warn('Approaching rate limit', {
        used: this.requests.length,
        max: this.maxRequests,
        remaining: this.maxRequests - this.requests.length,
      });
    }

    this.requests.push(now);
  }

  /**
   * Get current rate limit status
   */
  getStatus(): RateLimitStatus {
    const now = this.now();
    this.pruneExpired(now);

    const oldestRequest = this.requests[0];
    const resetsAt = oldestRequest !== undefined
      ? new Date(oldestRequest + this.windowMs)
      : new Date(now + this.windowMs);

    return {
      remaining: Math.max(0, this.maxRequests - this.requests.length),
      resetsAt,
      usedToday: this.requests.length,
    };
  }

  /**
   * Check if a request can be made without throwing
   */
  canAcquire(): boolean {
    const now = this.now();
    this.pruneExpired(now);
    return this.requests.length < this.maxRequests;
  }

  /**
   * Reset the rate limiter (for testing)
   */
  reset(): void {
    this.requests = [];
  }

  private pruneExpired(now: number): void {
    const windowStart = now - this.windowMs;
    let firstValid = 0;
    while (firstValid < this.requests.length && this.requests[firstValid] <= windowStart) {
      firstValid++;
    }
    if (firstValid > 0) {
      this.requests.splice(0, firstValid);
    }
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
