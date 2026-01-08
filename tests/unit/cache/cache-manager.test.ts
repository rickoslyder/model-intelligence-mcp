import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { CacheManager } from '../../../src/cache/cache-manager.js';

describe('CacheManager', () => {
  let cache: CacheManager;

  beforeEach(() => {
    cache = new CacheManager({
      defaultTTL: 1000, // 1 second for fast tests
    });
  });

  afterEach(() => {
    cache.shutdown();
  });

  describe('get/set', () => {
    it('stores and retrieves values', () => {
      cache.set('key1', { value: 'test' });
      expect(cache.get('key1')).toEqual({ value: 'test' });
    });

    it('returns null for missing keys', () => {
      expect(cache.get('nonexistent')).toBeNull();
    });

    it('returns null for expired entries', async () => {
      cache.set('expiring', 'value', 50); // 50ms TTL

      expect(cache.get('expiring')).toBe('value');

      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(cache.get('expiring')).toBeNull();
    });

    it('uses custom TTL when provided', async () => {
      cache.set('custom', 'value', 500);

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(cache.get('custom')).toBe('value'); // Still valid

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(cache.get('custom')).toBeNull(); // Expired
    });
  });

  describe('has', () => {
    it('returns true for existing keys', () => {
      cache.set('exists', 'value');
      expect(cache.has('exists')).toBe(true);
    });

    it('returns false for missing keys', () => {
      expect(cache.has('missing')).toBe(false);
    });

    it('returns false for expired keys', async () => {
      cache.set('expiring', 'value', 50);
      expect(cache.has('expiring')).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(cache.has('expiring')).toBe(false);
    });
  });

  describe('delete', () => {
    it('removes existing keys', () => {
      cache.set('toDelete', 'value');
      expect(cache.delete('toDelete')).toBe(true);
      expect(cache.get('toDelete')).toBeNull();
    });

    it('returns false for missing keys', () => {
      expect(cache.delete('nonexistent')).toBe(false);
    });
  });

  describe('invalidate', () => {
    it('removes entries matching string pattern', () => {
      cache.set('model:gpt-4o', { name: 'GPT-4o' });
      cache.set('model:claude', { name: 'Claude' });
      cache.set('pricing:gpt-4o', { price: 10 });

      const count = cache.invalidate('model:');
      expect(count).toBe(2);
      expect(cache.get('model:gpt-4o')).toBeNull();
      expect(cache.get('model:claude')).toBeNull();
      expect(cache.get('pricing:gpt-4o')).not.toBeNull();
    });

    it('removes entries matching regex pattern', () => {
      cache.set('model:gpt-4o', { name: 'GPT-4o' });
      cache.set('model:gpt-4o-mini', { name: 'GPT-4o Mini' });
      cache.set('model:claude', { name: 'Claude' });

      const count = cache.invalidate(/gpt/i);
      expect(count).toBe(2);
      expect(cache.get('model:claude')).not.toBeNull();
    });
  });

  describe('clear', () => {
    it('removes all entries', () => {
      cache.set('key1', 'value1');
      cache.set('key2', 'value2');
      cache.set('key3', 'value3');

      cache.clear();

      expect(cache.get('key1')).toBeNull();
      expect(cache.get('key2')).toBeNull();
      expect(cache.get('key3')).toBeNull();
    });
  });

  describe('metadata tracking', () => {
    it('tracks cache hits', () => {
      cache.set('key', 'value');

      cache.get('key'); // hit
      cache.get('key'); // hit
      cache.get('key'); // hit

      const metadata = cache.getMetadata();
      expect(metadata.cache_hits).toBe(3);
    });

    it('tracks cache misses', () => {
      cache.get('missing1');
      cache.get('missing2');

      const metadata = cache.getMetadata();
      expect(metadata.cache_misses).toBe(2);
    });

    it('calculates hit rate correctly', () => {
      cache.set('key', 'value');

      cache.get('key'); // hit
      cache.get('key'); // hit
      cache.get('missing'); // miss

      const stats = cache.getStats();
      expect(stats.hitRate).toBeCloseTo(0.67, 1);
    });
  });

  describe('AA request tracking', () => {
    it('tracks AA requests', () => {
      cache.recordAARequest();
      cache.recordAARequest();
      cache.recordAARequest();

      const metadata = cache.getMetadata();
      expect(metadata.aa_requests_today).toBe(3);
    });

    it('calculates remaining requests', () => {
      cache.recordAARequest();

      const stats = cache.getStats();
      expect(stats.aaRequestsRemaining).toBe(999);
    });
  });

  describe('model refresh tracking', () => {
    it('records model refresh', () => {
      cache.recordModelRefresh(150);

      const metadata = cache.getMetadata();
      expect(metadata.total_models).toBe(150);
      expect(metadata.last_full_refresh).toBeGreaterThan(0);
    });

    it('formats freshness correctly', () => {
      cache.recordModelRefresh(100);

      const stats = cache.getStats();
      expect(stats.lastRefresh).toMatch(/\d+m ago/);
    });
  });

  describe('getEntry', () => {
    it('returns entry with metadata', () => {
      cache.set('key', 'value', 1000, 'artificial_analysis');

      const entry = cache.getEntry('key');
      expect(entry).not.toBeNull();
      expect(entry?.data).toBe('value');
      expect(entry?.source).toBe('artificial_analysis');
      expect(entry?.created_at).toBeDefined();
      expect(entry?.expires_at).toBeDefined();
    });
  });
});
