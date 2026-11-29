import type { CacheConfig, CacheMetadata, CacheEntry } from '../types/cache.js';
import { TTL } from '../types/cache.js';
import {
  CACHE_DEFAULTS,
  decideSingleFlightRead,
  transitionCacheState,
} from '../core/cache-state.js';
import { MemoryStore } from './memory-store.js';
import { FileStore } from './file-store.js';
import { logger } from '../utils/logger.js';

export interface GetOrRefreshOptions<T> {
  ttl?: number;
  source?: CacheEntry<T>['source'];
  forceRefresh?: boolean;
  allowStaleOnError?: boolean;
  shouldCache?: (value: T) => boolean;
}

interface InFlightRecord {
  readonly id: symbol;
  readonly promise: Promise<unknown>;
  readonly epoch: number;
}

/**
 * Two-tier cache manager with:
 * - Bounded LRU L1 MemoryStore + stale grace retention
 * - Durable atomic L2 FileStore
 * - Single-flight refresh coalescing per key
 * - Monotonic epoch invalidation guard against stale-writeback races
 */
export class CacheManager {
  private readonly memoryStore: MemoryStore;
  private readonly fileStore: FileStore | null;
  private metadata: CacheMetadata;
  private readonly config: CacheConfig;
  private readonly now: () => number;
  private persistTimer?: NodeJS.Timeout;

  private globalEpoch = 0;
  private readonly keyEpochs = new Map<string, number>();
  private readonly inFlight = new Map<string, InFlightRecord>();

  constructor(config: CacheConfig) {
    this.config = config;
    this.now = config.now ?? (() => Date.now());
    this.memoryStore = new MemoryStore({
      maxEntries: config.maxEntries,
      staleGraceMs: config.staleGraceMs,
      now: this.now,
    });
    this.fileStore = config.persistPath
      ? new FileStore(config.persistPath, {
          maxFileSizeBytes: config.maxFileSizeBytes,
          maxEntries: config.maxEntries,
          now: this.now,
        })
      : null;

    this.metadata = {
      last_full_refresh: 0,
      aa_requests_today: 0,
      aa_requests_reset_at: this.getNextMidnightUTC(),
      total_models: 0,
      cache_hits: 0,
      cache_misses: 0,
    };

    if (this.fileStore) {
      const loaded = this.fileStore.load();
      if (loaded) {
        this.memoryStore.import(loaded.store);
        this.metadata = loaded.metadata;
      }

      const intervalMs = config.persistIntervalMs ?? CACHE_DEFAULTS.persistIntervalMs;
      this.persistTimer = setInterval(() => this.persistToDisk(), intervalMs);
      this.persistTimer.unref?.();
    }

    this.checkDailyReset();
  }

  /**
   * Read-through with canonical single-flight coalescing, epoch invalidation guard,
   * and optional stale-on-error fallback.
   */
  async getOrRefresh<T>(
    key: string,
    fetcher: () => Promise<T>,
    options: GetOrRefreshOptions<T> = {}
  ): Promise<T> {
    const inspected = this.memoryStore.inspect<T>(key);
    const existingFlight = this.inFlight.get(key);
    const decision = decideSingleFlightRead(
      inspected.state,
      existingFlight !== undefined,
      options.forceRefresh ?? false
    );

    if (decision.action === 'serve_fresh' && inspected.entry) {
      this.metadata.cache_hits++;
      return inspected.entry.data;
    }

    this.metadata.cache_misses++;

    if (decision.action === 'join_inflight' && existingFlight) {
      return (await existingFlight.promise) as T;
    }

    // Start single-flight upstream refresh
    const startEpoch = this.getKeyEpoch(key);
    const ttl = options.ttl ?? this.config.defaultTTL;
    const source = options.source ?? 'merged';
    const allowStaleOnError = options.allowStaleOnError ?? true;

    const flightId = Symbol('inflight');

    const refreshPromise = (async (): Promise<T> => {
      try {
        const freshValue = await fetcher();
        const sameEpoch = this.getKeyEpoch(key) === startEpoch;
        const transition = transitionCacheState(
          'refreshing',
          sameEpoch ? 'refresh_succeed_same_epoch' : 'refresh_succeed_stale_epoch'
        );

        if (transition.writeCache && (options.shouldCache ? options.shouldCache(freshValue) : true)) {
          this.memoryStore.set(key, freshValue, ttl, source);
        }
        return freshValue;
      } catch (error) {
        const sameEpoch = this.getKeyEpoch(key) === startEpoch;
        const staleValue = sameEpoch ? this.memoryStore.getStale<T>(key) : null;
        const hasStale = staleValue !== null;
        const transition = transitionCacheState(
          'refreshing',
          hasStale ? 'refresh_fail_with_stale' : 'refresh_fail_no_stale'
        );

        if (allowStaleOnError && transition.serveStale && staleValue !== null) {
          logger.warn('Serving stale cache entry after upstream refresh failure', { key });
          return staleValue;
        }
        throw error;
      } finally {
        if (this.inFlight.get(key)?.id === flightId) {
          this.inFlight.delete(key);
        }
      }
    })();

    this.inFlight.set(key, { id: flightId, promise: refreshPromise, epoch: startEpoch });

    return refreshPromise;
  }

  /**
   * Get a fresh value from the cache.
   */
  get<T>(key: string): T | null {
    const value = this.memoryStore.get<T>(key);

    if (value !== null) {
      this.metadata.cache_hits++;
      return value;
    }

    this.metadata.cache_misses++;
    return null;
  }

  /**
   * Get a stale or fresh value from the cache (for explicit fallback paths).
   */
  getStale<T>(key: string): T | null {
    return this.memoryStore.getStale<T>(key);
  }

  /**
   * Get fresh cache entry with metadata.
   */
  getEntry<T>(key: string): CacheEntry<T> | null {
    const entry = this.memoryStore.getEntry<T>(key);

    if (entry !== null) {
      this.metadata.cache_hits++;
      return entry;
    }

    this.metadata.cache_misses++;
    return null;
  }

  /**
   * Set a value in the cache.
   */
  set<T>(
    key: string,
    data: T,
    ttl?: number,
    source?: CacheEntry<T>['source']
  ): void {
    this.memoryStore.set(key, data, ttl ?? this.config.defaultTTL, source);
  }

  /**
   * Check if a key exists and is fresh in the cache.
   */
  has(key: string): boolean {
    return this.memoryStore.has(key);
  }

  /**
   * Delete a specific key and bump its invalidation epoch.
   */
  delete(key: string): boolean {
    this.bumpKeyEpoch(key);
    return this.memoryStore.delete(key);
  }

  /**
   * Invalidate cache entries matching a pattern and bump epochs to block stale in-flight writebacks.
   */
  invalidate(pattern: string | RegExp): number {
    let count = 0;
    const allKeys = new Set<string>([...this.memoryStore.keys(), ...this.inFlight.keys()]);

    for (const key of allKeys) {
      const matches =
        typeof pattern === 'string' ? key.includes(pattern) : pattern.test(key);
      if (matches) {
        this.bumpKeyEpoch(key);
        if (this.memoryStore.delete(key)) {
          count++;
        }
      }
    }

    logger.debug('Invalidated cache entries', { pattern: String(pattern), count });
    return count;
  }

  /**
   * Clear all cache entries and bump the global invalidation epoch.
   */
  clear(): void {
    this.globalEpoch++;
    this.memoryStore.clear();
    logger.info('Cleared all cache entries');
  }

  /**
   * Current invalidation epoch for a key (for observability and testing).
   */
  getKeyEpoch(key: string): number {
    return this.globalEpoch + (this.keyEpochs.get(key) ?? 0);
  }

  /**
   * Number of currently in-flight refreshes (for observability and testing).
   */
  getInFlightCount(): number {
    return this.inFlight.size;
  }

  /**
   * Get cache metadata for monitoring.
   */
  getMetadata(): CacheMetadata {
    return { ...this.metadata };
  }

  /**
   * Update metadata after API request.
   */
  recordAARequest(): void {
    this.checkDailyReset();
    this.metadata.aa_requests_today++;
  }

  /**
   * Update metadata after model refresh.
   */
  recordModelRefresh(modelCount: number): void {
    this.metadata.last_full_refresh = this.now();
    this.metadata.total_models = modelCount;
  }

  /**
   * Get cache statistics.
   */
  getStats(): {
    entries: number;
    hitRate: number;
    aaRequestsRemaining: number;
    lastRefresh: string;
  } {
    const totalRequests = this.metadata.cache_hits + this.metadata.cache_misses;
    const hitRate = totalRequests > 0 ? this.metadata.cache_hits / totalRequests : 0;

    return {
      entries: this.memoryStore.size(),
      hitRate: Math.round(hitRate * 100) / 100,
      aaRequestsRemaining: Math.max(0, 1000 - this.metadata.aa_requests_today),
      lastRefresh: this.formatFreshness(this.metadata.last_full_refresh),
    };
  }

  /**
   * Persist cache to disk (if configured).
   */
  persistToDisk(): void {
    if (!this.fileStore) return;

    const store = this.memoryStore.export();
    this.fileStore.save(store, this.metadata);
  }

  /**
   * Cleanup and shutdown.
   */
  shutdown(): void {
    if (this.persistTimer) {
      clearInterval(this.persistTimer);
      this.persistTimer = undefined;
    }
    this.persistToDisk();
  }

  private bumpKeyEpoch(key: string): void {
    const next = (this.keyEpochs.get(key) ?? 0) + 1;
    this.keyEpochs.set(key, next);
  }

  private checkDailyReset(): void {
    const nowMs = this.now();
    if (nowMs >= this.metadata.aa_requests_reset_at) {
      this.metadata.aa_requests_today = 0;
      this.metadata.aa_requests_reset_at = this.getNextMidnightUTC();
      logger.info('Reset daily AA request counter');
    }
  }

  private getNextMidnightUTC(): number {
    const now = new Date(this.now());
    const tomorrow = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
    );
    return tomorrow.getTime();
  }

  private formatFreshness(timestamp: number): string {
    if (!timestamp) return 'Never refreshed';

    const age = Math.max(0, this.now() - timestamp);
    const hours = Math.floor(age / (1000 * 60 * 60));
    const minutes = Math.floor((age % (1000 * 60 * 60)) / (1000 * 60));

    if (hours > 0) {
      return `${hours}h ${minutes}m ago`;
    }
    return `${minutes}m ago`;
  }
}

export { TTL };
