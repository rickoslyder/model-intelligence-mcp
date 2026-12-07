import type { CacheEntry } from '../types/cache.js';
import {
  CACHE_DEFAULTS,
  classifyCacheEntry,
  transitionCacheState,
  type CacheLookupOutcome,
  type CacheState,
} from '../core/cache-state.js';
import { isForbiddenKey } from '../core/validators.js';

export interface MemoryStoreOptions {
  maxEntries?: number;
  staleGraceMs?: number;
  now?: () => number;
}

export interface MemoryInspection<T> {
  readonly outcome: CacheLookupOutcome;
  readonly state: CacheState;
  readonly entry: CacheEntry<T> | null;
}

/**
 * Bounded LRU + TTL + stale-retention in-memory cache store.
 */
export class MemoryStore {
  private readonly store: Map<string, CacheEntry<unknown>> = new Map();
  private readonly maxEntries: number;
  private readonly staleGraceMs: number;
  private readonly now: () => number;

  constructor(options: MemoryStoreOptions = {}) {
    this.maxEntries = Math.max(
      1,
      Math.floor(options.maxEntries ?? CACHE_DEFAULTS.maxEntries)
    );
    this.staleGraceMs = Math.max(
      0,
      Math.floor(options.staleGraceMs ?? CACHE_DEFAULTS.staleGraceMs)
    );
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Inspect a key using canonical freshness classification without deleting stale entries.
   */
  inspect<T>(key: string): MemoryInspection<T> {
    if (isForbiddenKey(key)) {
      return { outcome: 'miss', state: 'empty', entry: null };
    }

    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      return { outcome: 'miss', state: 'empty', entry: null };
    }

    const nowMs = this.now();
    const staleUntilMs = entry.expires_at + this.staleGraceMs;
    const outcome = classifyCacheEntry(true, nowMs, entry.expires_at, staleUntilMs);

    if (outcome === 'hit_fresh') {
      // Touch for LRU recency
      this.store.delete(key);
      this.store.set(key, entry);
      return { outcome: 'hit_fresh', state: 'fresh', entry };
    }

    if (outcome === 'hit_stale') {
      return { outcome: 'hit_stale', state: 'stale', entry };
    }

    // Past stale grace window: evict completely per canonical transition table
    const evictTransition = transitionCacheState('stale', 'evict');
    this.store.delete(key);
    return { outcome: 'miss', state: evictTransition.nextState, entry: null };
  }

  /**
   * Get a fresh value from the cache.
   * Returns null if missing or expired (preserving stale entry within grace window).
   */
  get<T>(key: string): T | null {
    const inspected = this.inspect<T>(key);
    return inspected.outcome === 'hit_fresh' && inspected.entry
      ? inspected.entry.data
      : null;
  }

  /**
   * Get a value even if expired, as long as it is within staleGraceMs.
   */
  getStale<T>(key: string): T | null {
    const inspected = this.inspect<T>(key);
    return inspected.entry ? inspected.entry.data : null;
  }

  /**
   * Get the raw fresh cache entry (including metadata).
   */
  getEntry<T>(key: string): CacheEntry<T> | null {
    const inspected = this.inspect<T>(key);
    return inspected.outcome === 'hit_fresh' ? inspected.entry : null;
  }

  /**
   * Set a value in the cache with LRU + expired eviction when at capacity.
   */
  set<T>(
    key: string,
    data: T,
    ttl: number,
    source: CacheEntry<T>['source'] = 'merged'
  ): void {
    if (isForbiddenKey(key) || key.length === 0) {
      return;
    }

    const safeTtl = Number.isFinite(ttl) && ttl >= 0 ? ttl : 0;
    const nowMs = this.now();

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.evictOne(nowMs);
    }

    this.store.set(key, {
      data,
      created_at: nowMs,
      expires_at: nowMs + safeTtl,
      source,
    });
  }

  /**
   * Check if a key exists and is fresh (not expired).
   */
  has(key: string): boolean {
    return this.inspect(key).outcome === 'hit_fresh';
  }

  /**
   * Check if a key has a fresh or stale entry available.
   */
  hasStale(key: string): boolean {
    return this.inspect(key).entry !== null;
  }

  /**
   * Delete a key from the cache.
   */
  delete(key: string): boolean {
    return this.store.delete(key);
  }

  /**
   * Clear all entries from the cache.
   */
  clear(): void {
    this.store.clear();
  }

  /**
   * Get all keys currently stored.
   */
  keys(): string[] {
    return Array.from(this.store.keys());
  }

  /**
   * Get the number of entries currently stored.
   */
  size(): number {
    return this.store.size;
  }

  /**
   * Get configured maximum entries capacity.
   */
  capacity(): number {
    return this.maxEntries;
  }

  /**
   * Remove all expired entries (past expires_at).
   */
  prune(): number {
    const nowMs = this.now();
    let pruned = 0;

    for (const [key, entry] of this.store.entries()) {
      if (nowMs > entry.expires_at) {
        this.store.delete(key);
        pruned++;
      }
    }

    return pruned;
  }

  /**
   * Export all non-expired entries safely for persistence.
   */
  export(): Record<string, CacheEntry<unknown>> {
    const nowMs = this.now();
    const out: Record<string, CacheEntry<unknown>> = {};
    for (const [key, entry] of this.store.entries()) {
      if (!isForbiddenKey(key) && entry.expires_at > nowMs) {
        out[key] = entry;
      }
    }
    return out;
  }

  /**
   * Import non-expired entries from persistence up to maxEntries capacity.
   */
  import(entries: Record<string, CacheEntry<unknown>>): number {
    const nowMs = this.now();
    let imported = 0;

    for (const [key, entry] of Object.entries(entries)) {
      if (isForbiddenKey(key) || key.length === 0) {
        continue;
      }
      if (entry.expires_at > nowMs) {
        if (!this.store.has(key) && this.store.size >= this.maxEntries) {
          this.evictOne(nowMs);
        }
        this.store.set(key, entry);
        imported++;
      }
    }

    return imported;
  }

  private evictOne(nowMs: number): void {
    // Prefer evicting the oldest expired/stale entry first
    for (const [k, entry] of this.store.entries()) {
      if (nowMs > entry.expires_at) {
        const transition = transitionCacheState('stale', 'evict');
        if (transition.nextState === 'empty') {
          this.store.delete(k);
        }
        return;
      }
    }
    // Otherwise evict least-recently-used entry (head of Map insertion order)
    const oldestKey = this.store.keys().next().value;
    if (oldestKey !== undefined) {
      const transition = transitionCacheState('fresh', 'evict');
      if (transition.nextState === 'empty') {
        this.store.delete(oldestKey);
      }
    }
  }
}
