import type { CacheConfig, CacheMetadata, CacheEntry } from '../types/cache.js';
import { TTL } from '../types/cache.js';
import { MemoryStore } from './memory-store.js';
import { FileStore } from './file-store.js';
import { logger } from '../utils/logger.js';

/**
 * Cache manager that orchestrates memory and file-based caching
 */
export class CacheManager {
  private memoryStore: MemoryStore;
  private fileStore: FileStore | null;
  private metadata: CacheMetadata;
  private config: CacheConfig;
  private persistTimer?: NodeJS.Timeout;

  constructor(config: CacheConfig) {
    this.config = config;
    this.memoryStore = new MemoryStore();
    this.fileStore = config.persistPath ? new FileStore(config.persistPath) : null;

    // Initialize metadata
    this.metadata = {
      last_full_refresh: 0,
      aa_requests_today: 0,
      aa_requests_reset_at: this.getNextMidnightUTC(),
      total_models: 0,
      cache_hits: 0,
      cache_misses: 0,
    };

    // Load from disk if persistence is enabled
    if (this.fileStore) {
      const loaded = this.fileStore.load();
      if (loaded) {
        this.memoryStore.import(loaded.store);
        this.metadata = loaded.metadata;
      }

      // Set up periodic persistence (every 5 minutes)
      this.persistTimer = setInterval(() => this.persistToDisk(), 5 * 60 * 1000);
    }

    // Check if we need to reset daily request counter
    this.checkDailyReset();
  }

  /**
   * Get a value from the cache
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
   * Get cache entry with metadata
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
   * Set a value in the cache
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
   * Check if a key exists in the cache
   */
  has(key: string): boolean {
    return this.memoryStore.has(key);
  }

  /**
   * Delete a specific key
   */
  delete(key: string): boolean {
    return this.memoryStore.delete(key);
  }

  /**
   * Invalidate cache entries matching a pattern
   */
  invalidate(pattern: string | RegExp): number {
    let count = 0;
    for (const key of this.memoryStore.keys()) {
      const matches =
        typeof pattern === 'string' ? key.includes(pattern) : pattern.test(key);
      if (matches) {
        this.memoryStore.delete(key);
        count++;
      }
    }

    logger.debug('Invalidated cache entries', { pattern: String(pattern), count });
    return count;
  }

  /**
   * Clear all cache entries
   */
  clear(): void {
    this.memoryStore.clear();
    logger.info('Cleared all cache entries');
  }

  /**
   * Get cache metadata for monitoring
   */
  getMetadata(): CacheMetadata {
    return { ...this.metadata };
  }

  /**
   * Update metadata after API request
   */
  recordAARequest(): void {
    this.checkDailyReset();
    this.metadata.aa_requests_today++;
  }

  /**
   * Update metadata after model refresh
   */
  recordModelRefresh(modelCount: number): void {
    this.metadata.last_full_refresh = Date.now();
    this.metadata.total_models = modelCount;
  }

  /**
   * Get cache statistics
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
      aaRequestsRemaining: 1000 - this.metadata.aa_requests_today,
      lastRefresh: this.formatFreshness(this.metadata.last_full_refresh),
    };
  }

  /**
   * Persist cache to disk (if configured)
   */
  persistToDisk(): void {
    if (!this.fileStore) return;

    const store = this.memoryStore.export();
    this.fileStore.save(store, this.metadata);
  }

  /**
   * Cleanup and shutdown
   */
  shutdown(): void {
    if (this.persistTimer) {
      clearInterval(this.persistTimer);
    }
    this.persistToDisk();
  }

  private checkDailyReset(): void {
    const now = Date.now();
    if (now >= this.metadata.aa_requests_reset_at) {
      this.metadata.aa_requests_today = 0;
      this.metadata.aa_requests_reset_at = this.getNextMidnightUTC();
      logger.info('Reset daily AA request counter');
    }
  }

  private getNextMidnightUTC(): number {
    const now = new Date();
    const tomorrow = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
    );
    return tomorrow.getTime();
  }

  private formatFreshness(timestamp: number): string {
    if (!timestamp) return 'Never refreshed';

    const age = Date.now() - timestamp;
    const hours = Math.floor(age / (1000 * 60 * 60));
    const minutes = Math.floor((age % (1000 * 60 * 60)) / (1000 * 60));

    if (hours > 0) {
      return `${hours}h ${minutes}m ago`;
    }
    return `${minutes}m ago`;
  }
}

export { TTL };
