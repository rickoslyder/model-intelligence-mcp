import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CacheManager } from '../../src/cache/cache-manager.js';
import { MemoryStore } from '../../src/cache/memory-store.js';
import { FileStore, sanitizeCacheKeyToFilename } from '../../src/cache/file-store.js';
import { ModelService } from '../../src/services/model-service.js';
import type { ArtificialAnalysisClient } from '../../src/clients/artificial-analysis.js';
import type { OpenRouterClient } from '../../src/clients/openrouter.js';
import { createMockAAClient, createMockORClient } from '../fixtures/index.js';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Cache Single-Flight, Epoch & Atomic FileStore Chaos', () => {
  describe('CacheManager single-flight & epoch invariants', () => {
    it('coalesces 50 concurrent cold reads into exactly 1 upstream fetch', async () => {
      let nowMs = 1_000_000;
      const cache = new CacheManager({ defaultTTL: 10_000, now: () => nowMs });
      const gate = createDeferred<string>();
      let fetchCalls = 0;
      let activeConcurrent = 0;
      let maxConcurrent = 0;

      const fetcher = async () => {
        fetchCalls++;
        activeConcurrent++;
        maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
        try {
          return await gate.promise;
        } finally {
          activeConcurrent--;
        }
      };

      const promises = Array.from({ length: 50 }, () => cache.getOrRefresh('hot-key', fetcher));
      expect(cache.getInFlightCount()).toBe(1);

      gate.resolve('fresh-value');
      const results = await Promise.all(promises);

      expect(results.every((r) => r === 'fresh-value')).toBe(true);
      expect(fetchCalls).toBe(1);
      expect(maxConcurrent).toBe(1);
      expect(cache.getInFlightCount()).toBe(0);
      expect(cache.get('hot-key')).toBe('fresh-value');

      nowMs += 5_000;
      expect(await cache.getOrRefresh('hot-key', fetcher)).toBe('fresh-value');
      expect(fetchCalls).toBe(1);

      cache.shutdown();
    });

    it('blocks stale pre-invalidation fetch from overwriting post-invalidation cache', async () => {
      let nowMs = 1_000_000;
      const cache = new CacheManager({ defaultTTL: 60_000, now: () => nowMs });
      const gate = createDeferred<string>();

      const p1 = cache.getOrRefresh('models', () => gate.promise);
      expect(cache.getInFlightCount()).toBe(1);

      // Invalidate while refresh is in flight
      cache.invalidate('models');
      expect(cache.getKeyEpoch('models')).toBeGreaterThan(0);

      // Pre-invalidation fetch finishes -> returns value to caller but MUST NOT write to cache
      gate.resolve('stale-pre-invalidation');
      expect(await p1).toBe('stale-pre-invalidation');
      expect(cache.get('models')).toBeNull();
      expect(cache.getInFlightCount()).toBe(0);

      // Next call triggers a fresh post-invalidation fetch and writes cleanly
      const fresh = await cache.getOrRefresh('models', async () => 'post-invalidation-fresh');
      expect(fresh).toBe('post-invalidation-fresh');
      expect(cache.get('models')).toBe('post-invalidation-fresh');

      cache.shutdown();
    });

    it('serves stale entry on upstream error when epoch unchanged, but throws after invalidation', async () => {
      let nowMs = 1_000_000;
      const cache = new CacheManager({
        defaultTTL: 1_000,
        staleGraceMs: 60_000,
        now: () => nowMs,
      });

      cache.set('catalog', ['m1', 'm2'], 1_000, 'merged');
      nowMs += 2_000; // expired, but within staleGraceMs
      expect(cache.get('catalog')).toBeNull();

      // Upstream outage -> serves stale entry & cleans inflight
      const served = await cache.getOrRefresh('catalog', async () => {
        throw new Error('upstream 503');
      });
      expect(served).toEqual(['m1', 'm2']);
      expect(cache.getInFlightCount()).toBe(0);

      // After explicit clear/invalidation, stale data must NOT be served
      cache.clear();
      await expect(
        cache.getOrRefresh('catalog', async () => {
          throw new Error('upstream 503');
        })
      ).rejects.toThrow('upstream 503');
      expect(cache.getInFlightCount()).toBe(0);

      cache.shutdown();
    });

    it('preserves all invariants across 150 seeded concurrent interleavings', async () => {
      const rand = mulberry32(0x1337c0de);
      let nowMs = 5_000_000;
      const cache = new CacheManager({
        defaultTTL: 500,
        staleGraceMs: 5_000,
        maxEntries: 16,
        now: () => nowMs,
      });

      const keys = ['k0', 'k1', 'k2', 'k3'];
      const activePerKey = new Map<string, number>();

      for (let step = 0; step < 150; step++) {
        const key = keys[Math.floor(rand() * keys.length)];
        const op = rand();

        if (op < 0.15) {
          nowMs += Math.floor(rand() * 800);
        } else if (op < 0.25) {
          cache.invalidate(key);
        } else if (op < 0.3) {
          cache.clear();
        } else {
          const gate = createDeferred<string>();
          gate.promise.catch(() => undefined); // Prevent unhandled rejection when fresh cache hits skip fetcher
          const startEpoch = cache.getKeyEpoch(key);
          const shouldFail = rand() < 0.35;
          const invalidateMidFlight = rand() < 0.3;

          const makeFetcher = () => async () => {
            const cur = (activePerKey.get(key) ?? 0) + 1;
            activePerKey.set(key, cur);
            expect(cur).toBeLessThanOrEqual(1); // Single-flight invariant!
            try {
              return await gate.promise;
            } finally {
              activePerKey.set(key, (activePerKey.get(key) ?? 1) - 1);
            }
          };

          // Launch 3 concurrent readers on the same key
          const readers = [
            cache.getOrRefresh(key, makeFetcher()),
            cache.getOrRefresh(key, makeFetcher()),
            cache.getOrRefresh(key, makeFetcher()),
          ];

          if (invalidateMidFlight) {
            cache.delete(key);
          }

          if (shouldFail) {
            gate.reject(new Error(`boom-${step}`));
          } else {
            gate.resolve(`val-epoch-${startEpoch}-step-${step}`);
          }

          await Promise.allSettled(readers);
          expect(cache.getInFlightCount()).toBe(0);

          // If invalidated mid-flight, the stale fetch must never have cached its value
          if (invalidateMidFlight) {
            expect(cache.get(key)).toBeNull();
          }
        }
      }

      cache.shutdown();
    });
  });

  describe('MemoryStore bounded LRU eviction', () => {
    it('never exceeds maxEntries under 500 seeded random insertions', () => {
      const rand = mulberry32(42);
      let nowMs = 1_000_000;
      const store = new MemoryStore({ maxEntries: 25, staleGraceMs: 1000, now: () => nowMs });

      for (let i = 0; i < 500; i++) {
        const key = `k-${Math.floor(rand() * 120)}`;
        store.set(key, i, 50 + Math.floor(rand() * 200));
        if (i % 7 === 0) {
          store.get(`k-${Math.floor(rand() * 120)}`);
        }
        nowMs += 5;
        expect(store.size()).toBeLessThanOrEqual(25);
      }

      // Forbidden prototype keys are never stored
      store.set('__proto__', 'evil', 1000);
      store.set('constructor', 'evil', 1000);
      expect(store.get('__proto__')).toBeNull();
      expect(store.get('constructor')).toBeNull();
    });
  });

  describe('FileStore atomic persistence, confinement, symlinks & corruption recovery', () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'mi-mcp-chaos-'));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('saves, reloads, and deletes atomically in ESM without leaving temp files', () => {
      const nowMs = 1_700_000_000_000;
      const cachePath = join(dir, 'cache.json');
      const store = new FileStore(cachePath, { now: () => nowMs });

      const ok = store.save(
        {
          all_models: {
            data: [{ id: 'openai/gpt-4o' }],
            created_at: nowMs,
            expires_at: nowMs + 60_000,
            source: 'merged',
          },
        },
        {
          last_full_refresh: nowMs,
          aa_requests_today: 3,
          aa_requests_reset_at: nowMs + 86_400_000,
          total_models: 1,
          cache_hits: 4,
          cache_misses: 1,
        }
      );

      expect(ok).toBe(true);
      expect(readdirSync(dir)).toEqual(['cache.json']); // Zero orphaned .tmp-* files

      const loaded = store.load();
      expect(loaded).not.toBeNull();
      expect(loaded!.store.all_models.data).toEqual([{ id: 'openai/gpt-4o' }]);
      expect(loaded!.metadata.aa_requests_today).toBe(3);

      expect(store.delete()).toBe(true);
      expect(existsSync(cachePath)).toBe(false);
    });

    it('quarantines corrupt and truncated JSON files and recovers cleanly', () => {
      const cachePath = join(dir, 'corrupt.json');
      writeFileSync(cachePath, '{"store": {"a": ', 'utf-8');

      const store = new FileStore(cachePath, { now: () => 1_700_000_000_000 });
      expect(store.load()).toBeNull();

      // Corrupt file was quarantined so the original path is clean
      expect(existsSync(cachePath)).toBe(false);
      const files = readdirSync(dir);
      expect(files.some((f) => f.startsWith('corrupt.json.corrupt-'))).toBe(true);
    });

    it('strips prototype-pollution keys from persisted cache JSON', () => {
      const nowMs = 1_700_000_000_000;
      const cachePath = join(dir, 'proto.json');
      writeFileSync(
        cachePath,
        `{"store":{"__proto__":{"data":{"polluted":true},"created_at":${nowMs},"expires_at":${nowMs + 60000},"source":"merged"},"safe":{"data":"ok","created_at":${nowMs},"expires_at":${nowMs + 60000},"source":"merged"}},"metadata":{}}`,
        'utf-8'
      );

      const store = new FileStore(cachePath, { now: () => nowMs });
      const loaded = store.load();
      expect(loaded).not.toBeNull();
      expect(Object.keys(loaded!.store)).toEqual(['safe']);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('rejects symlinks on load, save, and delete without touching symlink target', () => {
      const targetFile = join(dir, 'sensitive-target.txt');
      const linkFile = join(dir, 'cache-link.json');
      writeFileSync(targetFile, 'DO_NOT_OVERWRITE', 'utf-8');
      symlinkSync(targetFile, linkFile);

      const store = new FileStore(linkFile);
      expect(store.load()).toBeNull();
      expect(
        store.save(
          {},
          {
            last_full_refresh: 0,
            aa_requests_today: 0,
            aa_requests_reset_at: 1,
            total_models: 0,
            cache_hits: 0,
            cache_misses: 0,
          }
        )
      ).toBe(false);
      expect(store.delete()).toBe(false);
      expect(readFileSync(targetFile, 'utf-8')).toBe('DO_NOT_OVERWRITE');
    });

    it('rejects oversized cache files before parsing', () => {
      const cachePath = join(dir, 'huge.json');
      writeFileSync(cachePath, 'x'.repeat(4096), 'utf-8');
      const store = new FileStore(cachePath, { maxFileSizeBytes: 1024 });
      expect(store.load()).toBeNull();
    });

    it('confines traversal keys strictly inside cache dir and rejects NUL bytes', () => {
      const store = new FileStore(join(dir, 'cache.json'), { now: () => 1_700_000_000_000 });

      const traversalKeys = [
        '../../../etc/passwd',
        '..\\..\\windows\\system32',
        '/etc/shadow',
        'model:../../escape',
      ];

      for (const k of traversalKeys) {
        const resolved = store.resolveKeyPath(k);
        expect(resolved.startsWith(dir + '/')).toBe(true);
        expect(sanitizeCacheKeyToFilename(k)).not.toContain('..');
        expect(sanitizeCacheKeyToFilename(k)).not.toContain('/');
      }

      expect(() => sanitizeCacheKeyToFilename('bad\0key')).toThrow('NUL');
      expect(() => new FileStore(join(dir, 'bad\0.json'))).toThrow('NUL');
    });
  });

  describe('ModelService single-flight and total-outage stale fallback', () => {
    it('coalesces concurrent getAllModels and serves stale data when both upstreams fail', async () => {
      let nowMs = 1_000_000;
      const aaMock = createMockAAClient();
      const orMock = createMockORClient();
      const cache = new CacheManager({ defaultTTL: 1_000, staleGraceMs: 60_000, now: () => nowMs });
      const service = new ModelService({
        aaClient: aaMock as unknown as ArtificialAnalysisClient,
        orClient: orMock as unknown as OpenRouterClient,
        cache,
      });

      // 10 concurrent startup calls -> single upstream fetch each
      const batch = await Promise.all(Array.from({ length: 10 }, () => service.getAllModels()));
      expect(aaMock.getModels).toHaveBeenCalledTimes(1);
      expect(orMock.getModels).toHaveBeenCalledTimes(1);
      expect(batch[0].length).toBe(6);

      // Expire TTL, simulate total outage of BOTH upstreams
      nowMs += 5_000;
      aaMock.getModels.mockRejectedValueOnce(new Error('AA down'));
      orMock.getModels.mockRejectedValueOnce(new Error('OR down'));

      const fallback = await service.getAllModels();
      expect(fallback.length).toBe(6);

      cache.shutdown();
    });
  });
});
