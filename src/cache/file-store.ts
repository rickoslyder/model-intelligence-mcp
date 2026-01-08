import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CacheEntry, CacheMetadata } from '../types/cache.js';
import { logger } from '../utils/logger.js';

interface PersistedCache {
  store: Record<string, CacheEntry<unknown>>;
  metadata: CacheMetadata;
  persisted_at: number;
}

/**
 * File-based cache persistence layer
 * Provides optional persistence for the in-memory cache
 */
export class FileStore {
  private path: string;

  constructor(path: string) {
    this.path = path;
  }

  /**
   * Load cache from disk
   * Returns null if file doesn't exist or is invalid
   */
  load(): { store: Record<string, CacheEntry<unknown>>; metadata: CacheMetadata } | null {
    if (!existsSync(this.path)) {
      logger.debug('Cache file does not exist', { path: this.path });
      return null;
    }

    try {
      const data = readFileSync(this.path, 'utf-8');
      const parsed: PersistedCache = JSON.parse(data);

      // Filter out expired entries
      const now = Date.now();
      const validStore: Record<string, CacheEntry<unknown>> = {};

      for (const [key, entry] of Object.entries(parsed.store || {})) {
        if (entry.expires_at > now) {
          validStore[key] = entry;
        }
      }

      const validCount = Object.keys(validStore).length;
      const expiredCount = Object.keys(parsed.store || {}).length - validCount;

      logger.info('Loaded cache from disk', {
        path: this.path,
        validEntries: validCount,
        expiredEntries: expiredCount,
      });

      return {
        store: validStore,
        metadata: parsed.metadata || this.defaultMetadata(),
      };
    } catch (error) {
      logger.warn('Failed to load cache from disk', {
        path: this.path,
        error: (error as Error).message,
      });
      return null;
    }
  }

  /**
   * Persist cache to disk
   * Uses atomic write (write to temp file then rename)
   */
  save(
    store: Record<string, CacheEntry<unknown>>,
    metadata: CacheMetadata
  ): boolean {
    try {
      // Ensure directory exists
      const dir = dirname(this.path);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      const data: PersistedCache = {
        store,
        metadata,
        persisted_at: Date.now(),
      };

      // Write to temp file first for atomicity
      const tempPath = `${this.path}.tmp`;
      writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');

      // Rename to final path (atomic on most filesystems)
      const { renameSync } = require('node:fs');
      renameSync(tempPath, this.path);

      logger.debug('Persisted cache to disk', {
        path: this.path,
        entries: Object.keys(store).length,
      });

      return true;
    } catch (error) {
      logger.error('Failed to persist cache to disk', {
        path: this.path,
        error: (error as Error).message,
      });
      return false;
    }
  }

  /**
   * Delete the cache file
   */
  delete(): boolean {
    try {
      if (existsSync(this.path)) {
        const { unlinkSync } = require('node:fs');
        unlinkSync(this.path);
        logger.info('Deleted cache file', { path: this.path });
        return true;
      }
      return false;
    } catch (error) {
      logger.error('Failed to delete cache file', {
        path: this.path,
        error: (error as Error).message,
      });
      return false;
    }
  }

  private defaultMetadata(): CacheMetadata {
    return {
      last_full_refresh: 0,
      aa_requests_today: 0,
      aa_requests_reset_at: this.getNextMidnightUTC(),
      total_models: 0,
      cache_hits: 0,
      cache_misses: 0,
    };
  }

  private getNextMidnightUTC(): number {
    const now = new Date();
    const tomorrow = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
    );
    return tomorrow.getTime();
  }
}
