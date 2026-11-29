import type { CacheConfig, CacheMetadata, CacheEntry } from '../types/cache.js';
import { TTL } from '../types/cache.js';
import {
  CACHE_DEFAULTS,
  decideSingleFlightRead,
  transitionCacheState,
} from '../core/cache-state.js';
import { MemoryStore } from './memory-store.js';
import { FileStore } from './file-store.js';
import { APIError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export interface GetOrRefreshOptions<T> {
  ttl?: number;
  resolveTtl?: (value: T) => number;
  source?: CacheEntry<T>['source'];
  forceRefresh?: boolean;
  allowStaleOnError?: boolean;
  shouldCache?: (value: T) => boolean;
  signal?: AbortSignal;
}

interface InFlightRecord {
  readonly id: symbol;
  readonly promise: Promise<unknown>;
  readonly epoch: number;
  readonly abortController: AbortController;
  activeWaiters: number;
  settled: boolean;
}

/**
 * Two-tier cache manager with:
 * - Bounded LRU L1 MemoryStore + stale grace retention
 * - Durable atomic L2 FileStore
 * - Single-flight refresh coalescing per key with ref-counted caller abort isolation
 * - Monotonic epoch invalidation guard preventing stale-join and stale-writeback races
 */
export class CacheManager {
  private readonly memoryStore: MemoryStore;
  private readonly fileStore: FileStore | null;
  private metadata: CacheMetadata;
  private readonly config: CacheConfig;
  private readonly now: () => number;
  private readonly maxKeyEpochs: number;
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
    this.maxKeyEpochs = Math.max(CACHE_DEFAULTS.maxKeyEpochs, this.memoryStore.capacity() * 2);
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
   * caller-abort isolation, and optional stale-on-error fallback.
   */
  async getOrRefresh<T>(
    key: string,
    fetcher: (signal?: AbortSignal) => Promise<T>,
    options: GetOrRefreshOptions<T> = {}
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new APIError('Request aborted by caller', undefined, undefined, false);
    }

    const inspected = this.memoryStore.inspect<T>(key);
    const currentEpoch = this.getKeyEpoch(key);
    const existingFlight = this.inFlight.get(key);
    const activeFlight =
      existingFlight && existingFlight.epoch === currentEpoch ? existingFlight : undefined;

    const decision = decideSingleFlightRead(
      inspected.state,
      activeFlight !== undefined,
      options.forceRefresh ?? false
    );

    if (decision.action === 'serve_fresh' && inspected.entry) {
      this.metadata.cache_hits++;
      return inspected.entry.data;
    }

    this.metadata.cache_misses++;

    if (decision.action === 'join_inflight' && activeFlight) {
      return this.attachCallerToFlight<T>(activeFlight, options.signal);
    }

    if (!decision.startsUpstreamFetch) {
      throw new APIError('Invalid cache single-flight read decision', undefined, undefined, false);
    }

    // Start single-flight upstream refresh per canonical transition table
    const startTransition = transitionCacheState(inspected.state, 'refresh_start');
    const startEpoch = currentEpoch;
    const defaultTtl = options.ttl ?? this.config.defaultTTL;
    const source = options.source ?? 'merged';
    const allowStaleOnError = options.allowStaleOnError ?? true;

    const flightId = Symbol('inflight');
    const abortController = new AbortController();

    let resolveFlight!: (value: T) => void;
    let rejectFlight!: (reason?: unknown) => void;
    const flightPromise = new Promise<T>((resolve, reject) => {
      resolveFlight = resolve;
      rejectFlight = reject;
    });
    // Prevent UnhandledPromiseRejection if all callers abort before the shared fetch rejects
    flightPromise.catch(() => undefined);

    const flightRecord: InFlightRecord = {
      id: flightId,
      promise: flightPromise,
      epoch: startEpoch,
      abortController,
      activeWaiters: 0,
      settled: false,
    };

    // Register BEFORE invoking fetcher so a synchronous fetcher() throw can NEVER poison inFlight
    this.inFlight.set(key, flightRecord);
    const callerPromise = this.attachCallerToFlight<T>(flightRecord, options.signal);

    void (async () => {
      let clearInFlightAfterSettle = true;
      try {
        const freshValue = await fetcher(abortController.signal);
        const sameEpoch = this.getKeyEpoch(key) === startEpoch;
        const transition = transitionCacheState(
          startTransition.nextState,
          sameEpoch ? 'refresh_succeed_same_epoch' : 'refresh_succeed_stale_epoch'
        );
        clearInFlightAfterSettle = transition.clearInFlight;

        if (
          !abortController.signal.aborted &&
          transition.writeCache &&
          (options.shouldCache ? options.shouldCache(freshValue) : true)
        ) {
          const ttl = options.resolveTtl ? options.resolveTtl(freshValue) : defaultTtl;
          this.memoryStore.set(key, freshValue, ttl, source);
        }
        resolveFlight(freshValue);
      } catch (error) {
        const sameEpoch = this.getKeyEpoch(key) === startEpoch;
        const staleValue =
          sameEpoch && !abortController.signal.aborted
            ? this.memoryStore.getStale<T>(key)
            : null;
        const hasStale = staleValue !== null;
        const transition = transitionCacheState(
          startTransition.nextState,
          hasStale ? 'refresh_fail_with_stale' : 'refresh_fail_no_stale'
        );
        clearInFlightAfterSettle = transition.clearInFlight;

        if (allowStaleOnError && transition.serveStale && staleValue !== null) {
          logger.warn('Serving stale cache entry after upstream refresh failure', { key });
          resolveFlight(staleValue);
        } else {
          rejectFlight(error);
        }
      } finally {
        flightRecord.settled = true;
        if (clearInFlightAfterSettle && this.inFlight.get(key)?.id === flightId) {
          this.inFlight.delete(key);
        }
      }
    })();

    return callerPromise;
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
   * Delete a specific key, bump its invalidation epoch, and detach any superseded in-flight fetch.
   */
  delete(key: string): boolean {
    const hasMemory = this.memoryStore.hasStale(key);
    const hasFlight = this.inFlight.has(key);
    if (!hasMemory && !hasFlight) {
      return false;
    }

    const fromState = hasFlight ? 'refreshing' : 'fresh';
    const transition = transitionCacheState(fromState, 'invalidate');
    if (transition.bumpEpoch) {
      this.bumpKeyEpoch(key);
    }
    if (transition.clearInFlight) {
      this.inFlight.delete(key);
    }
    return this.memoryStore.delete(key);
  }

  /**
   * Invalidate cache entries matching a pattern, bump epochs, and detach superseded in-flight fetches.
   * Stateful RegExp flags (`g`, `y`) are stripped on a local clone so no keys are skipped.
   */
  invalidate(pattern: string | RegExp): number {
    let count = 0;
    const allKeys = new Set<string>([...this.memoryStore.keys(), ...this.inFlight.keys()]);
    const safeRegex =
      typeof pattern === 'string'
        ? null
        : new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''));

    for (const key of allKeys) {
      const matches =
        typeof pattern === 'string' ? key.includes(pattern) : safeRegex!.test(key);
      if (matches) {
        const fromState = this.inFlight.has(key) ? 'refreshing' : 'fresh';
        const transition = transitionCacheState(fromState, 'invalidate');
        if (transition.bumpEpoch) {
          this.bumpKeyEpoch(key);
        }
        if (transition.clearInFlight) {
          this.inFlight.delete(key);
        }
        if (this.memoryStore.delete(key)) {
          count++;
        }
      }
    }

    logger.debug('Invalidated cache entries', { pattern: String(pattern), count });
    return count;
  }

  /**
   * Clear all cache entries, advance global epoch monotonically (compacting keyEpochs),
   * and detach all superseded in-flight fetches.
   */
  clear(): void {
    const transition = transitionCacheState('fresh', 'invalidate');
    if (transition.bumpEpoch) {
      this.compactKeyEpochs();
    }
    if (transition.clearInFlight) {
      this.inFlight.clear();
    }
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
   * Number of tracked per-key epoch entries (bounded; for observability and testing).
   */
  getKeyEpochCount(): number {
    return this.keyEpochs.size;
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

  private attachCallerToFlight<T>(flight: InFlightRecord, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new APIError('Request aborted by caller', undefined, undefined, false));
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
      return (flight.promise as Promise<T>).finally(() => {
        releaseWaiter(false);
      });
    }

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        releaseWaiter(true);
        reject(new APIError('Request aborted by caller', undefined, undefined, false));
      };

      if (signal.aborted) {
        onAbort();
        return;
      }

      signal.addEventListener('abort', onAbort, { once: true });

      (flight.promise as Promise<T>).then(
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

  private bumpKeyEpoch(key: string): void {
    if (!this.keyEpochs.has(key) && this.keyEpochs.size >= this.maxKeyEpochs) {
      this.compactKeyEpochs();
      return;
    }
    const next = (this.keyEpochs.get(key) ?? 0) + 1;
    this.keyEpochs.set(key, next);
  }

  private compactKeyEpochs(): void {
    let maxDelta = 0;
    for (const delta of this.keyEpochs.values()) {
      if (delta > maxDelta) {
        maxDelta = delta;
      }
    }
    this.globalEpoch += maxDelta + 1;
    this.keyEpochs.clear();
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
