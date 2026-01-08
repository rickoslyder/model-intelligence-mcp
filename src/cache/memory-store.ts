import type { CacheEntry } from '../types/cache.js';

/**
 * In-memory cache store using Map with TTL support
 */
export class MemoryStore {
  private store: Map<string, CacheEntry<unknown>> = new Map();

  /**
   * Get a value from the cache
   * Returns null if not found or expired
   */
  get<T>(key: string): T | null {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;

    if (!entry) {
      return null;
    }

    // Check expiration
    if (Date.now() > entry.expires_at) {
      this.store.delete(key);
      return null;
    }

    return entry.data;
  }

  /**
   * Get the raw cache entry (including metadata)
   */
  getEntry<T>(key: string): CacheEntry<T> | null {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;

    if (!entry) {
      return null;
    }

    if (Date.now() > entry.expires_at) {
      this.store.delete(key);
      return null;
    }

    return entry;
  }

  /**
   * Set a value in the cache
   */
  set<T>(
    key: string,
    data: T,
    ttl: number,
    source: CacheEntry<T>['source'] = 'merged'
  ): void {
    const now = Date.now();
    this.store.set(key, {
      data,
      created_at: now,
      expires_at: now + ttl,
      source,
    });
  }

  /**
   * Check if a key exists and is not expired
   */
  has(key: string): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;

    if (Date.now() > entry.expires_at) {
      this.store.delete(key);
      return false;
    }

    return true;
  }

  /**
   * Delete a key from the cache
   */
  delete(key: string): boolean {
    return this.store.delete(key);
  }

  /**
   * Clear all entries from the cache
   */
  clear(): void {
    this.store.clear();
  }

  /**
   * Get all keys in the cache
   */
  keys(): string[] {
    return Array.from(this.store.keys());
  }

  /**
   * Get the number of entries in the cache
   */
  size(): number {
    return this.store.size;
  }

  /**
   * Remove expired entries
   */
  prune(): number {
    const now = Date.now();
    let pruned = 0;

    for (const [key, entry] of this.store.entries()) {
      if (now > entry.expires_at) {
        this.store.delete(key);
        pruned++;
      }
    }

    return pruned;
  }

  /**
   * Export all entries for persistence
   */
  export(): Record<string, CacheEntry<unknown>> {
    return Object.fromEntries(this.store);
  }

  /**
   * Import entries from persistence
   * Only imports non-expired entries
   */
  import(entries: Record<string, CacheEntry<unknown>>): number {
    const now = Date.now();
    let imported = 0;

    for (const [key, entry] of Object.entries(entries)) {
      if (entry.expires_at > now) {
        this.store.set(key, entry);
        imported++;
      }
    }

    return imported;
  }
}
