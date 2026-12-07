import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { RateLimitError } from '../../../src/utils/errors.js';

describe('RateLimiter', () => {
  let limiter: RateLimiter;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    limiter = new RateLimiter({
      maxRequests: 5,
      windowMs: 1000, // 1 second for fast tests
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('acquire', () => {
    it('allows requests under the limit', () => {
      expect(() => limiter.acquire()).not.toThrow();
      expect(() => limiter.acquire()).not.toThrow();
      expect(() => limiter.acquire()).not.toThrow();
    });

    it('throws RateLimitError when limit exceeded', () => {
      // Use up all requests
      for (let i = 0; i < 5; i++) {
        limiter.acquire();
      }

      expect(() => limiter.acquire()).toThrow(RateLimitError);
    });

    it('includes retry info in error', () => {
      for (let i = 0; i < 5; i++) {
        limiter.acquire();
      }

      try {
        limiter.acquire();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(RateLimitError);
        expect((error as RateLimitError).retryAfter).toBeDefined();
      }
    });
  });

  describe('getStatus', () => {
    it('returns correct remaining count', () => {
      expect(limiter.getStatus().remaining).toBe(5);

      limiter.acquire();
      expect(limiter.getStatus().remaining).toBe(4);

      limiter.acquire();
      expect(limiter.getStatus().remaining).toBe(3);
    });

    it('returns correct used count', () => {
      expect(limiter.getStatus().usedToday).toBe(0);

      limiter.acquire();
      limiter.acquire();
      expect(limiter.getStatus().usedToday).toBe(2);
    });

    it('returns reset time in the future', () => {
      limiter.acquire();
      const status = limiter.getStatus();
      expect(status.resetsAt.getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe('canAcquire', () => {
    it('returns true when under limit', () => {
      expect(limiter.canAcquire()).toBe(true);
    });

    it('returns false when at limit', () => {
      for (let i = 0; i < 5; i++) {
        limiter.acquire();
      }
      expect(limiter.canAcquire()).toBe(false);
    });
  });

  describe('sliding window', () => {
    it('allows requests after window expires', () => {
      // Use up all requests
      for (let i = 0; i < 5; i++) {
        limiter.acquire();
      }

      expect(limiter.canAcquire()).toBe(false);

      // Advance fake clock past window expiry
      vi.advanceTimersByTime(1100);

      expect(limiter.canAcquire()).toBe(true);
      expect(() => limiter.acquire()).not.toThrow();
    });
  });

  describe('reset', () => {
    it('clears all tracked requests', () => {
      limiter.acquire();
      limiter.acquire();
      expect(limiter.getStatus().usedToday).toBe(2);

      limiter.reset();
      expect(limiter.getStatus().usedToday).toBe(0);
      expect(limiter.getStatus().remaining).toBe(5);
    });
  });

  describe('warning threshold', () => {
    it('logs warning when approaching limit', () => {
      const warnLimiter = new RateLimiter({
        maxRequests: 10,
        windowMs: 1000,
        warningThreshold: 8,
      });

      // Mock logger
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // Use 8 requests (at threshold)
      for (let i = 0; i < 9; i++) {
        warnLimiter.acquire();
      }

      // Should have logged a warning
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });
});
