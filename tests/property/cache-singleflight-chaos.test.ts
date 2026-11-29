import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdirSync,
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
import { dispatchToolCall } from '../../src/server.js';
import type { UnifiedModel } from '../../src/types/unified-model.js';
import type { ArtificialAnalysisClient } from '../../src/clients/artificial-analysis.js';
import type { OpenRouterClient } from '../../src/clients/openrouter.js';
import { createMockAAClient, createMockORClient } from '../fixtures/index.js';

function makeValidUnifiedModel(id = 'openai/gpt-4o'): UnifiedModel {
  return {
    id,
    slug: id.replace('/', '-'),
    display_name: `Model ${id}`,
    provider: id.split('/')[0] ?? 'openai',
    provider_display_name: 'OpenAI',
    pricing: {
      input: 2.5,
      output: 10,
      currency: 'USD',
    },
    context_window: 128000,
    max_output_tokens: 4096,
    capabilities: {
      vision: true,
      function_calling: true,
      json_mode: true,
      streaming: true,
      system_prompts: true,
      logprobs: false,
      audio_input: false,
      audio_output: false,
      image_output: false,
    },
    benchmarks: {
      intelligence_index: 87,
      coding_index: 85,
      math_index: 82,
    },
    speed: {
      tokens_per_second: 150,
      ttft_ms: 180,
    },
    is_deprecated: false,
    sources: {
      artificial_analysis: true,
      openrouter: true,
    },
    last_updated: '2026-01-01T00:00:00.000Z',
  };
}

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

    it('[Finding 1] never poisons inFlight when fetcher throws synchronously', async () => {
      const cache = new CacheManager({ defaultTTL: 60_000 });

      const syncBoom = (): Promise<string> => {
        throw new Error('sync boom');
      };

      await expect(cache.getOrRefresh('sync-key', syncBoom)).rejects.toThrow('sync boom');
      expect(cache.getInFlightCount()).toBe(0);

      let recoveryCalls = 0;
      const recovered = await cache.getOrRefresh('sync-key', async () => {
        recoveryCalls++;
        return 'recovered-value';
      });
      expect(recovered).toBe('recovered-value');
      expect(recoveryCalls).toBe(1);
      expect(cache.getInFlightCount()).toBe(0);

      cache.shutdown();
    });

    it('[Finding 2] post-invalidation callers start fresh fetch instead of joining stale pre-invalidation flight', async () => {
      const cache = new CacheManager({ defaultTTL: 60_000 });

      for (const mode of ['invalidate', 'delete', 'clear'] as const) {
        const key = `stale-join-${mode}`;
        const gateA = createDeferred<string>();
        const gateB = createDeferred<string>();
        let freshBCalled = false;

        const pA = cache.getOrRefresh(key, () => gateA.promise);
        expect(cache.getInFlightCount()).toBe(1);

        if (mode === 'invalidate') {
          cache.invalidate(key);
        } else if (mode === 'delete') {
          cache.delete(key);
        } else {
          cache.clear();
        }

        // Caller B arrives AFTER invalidation while Caller A is still in flight
        const pB = cache.getOrRefresh(key, () => {
          freshBCalled = true;
          return gateB.promise;
        });
        expect(freshBCalled).toBe(true);

        gateA.resolve('STALE_V1');
        gateB.resolve('FRESH_V2');

        expect(await pA).toBe('STALE_V1');
        expect(await pB).toBe('FRESH_V2');
        expect(cache.get(key)).toBe('FRESH_V2');
        expect(cache.getInFlightCount()).toBe(0);
      }

      cache.shutdown();
    });

    it('[Finding 3] isolates caller AbortSignal in CacheManager single-flight and only aborts upstream when all waiters abort', async () => {
      const cache = new CacheManager({ defaultTTL: 60_000 });
      const gate = createDeferred<string>();
      let sharedSignalAborted = false;

      const acA = new AbortController();
      const acB = new AbortController();

      const pA = cache.getOrRefresh(
        'abort-iso',
        (sharedSignal) => {
          sharedSignal?.addEventListener('abort', () => {
            sharedSignalAborted = true;
          });
          return gate.promise;
        },
        { signal: acA.signal }
      );
      const pB = cache.getOrRefresh('abort-iso', async () => 'should-not-run', {
        signal: acB.signal,
      });

      // Caller A aborts -> Caller A rejects immediately, shared upstream continues for Caller B
      acA.abort();
      await expect(pA).rejects.toThrow('Request aborted by caller');
      expect(sharedSignalAborted).toBe(false);

      gate.resolve('SHARED_RESULT');
      expect(await pB).toBe('SHARED_RESULT');
      expect(cache.getInFlightCount()).toBe(0);

      // Now test when ALL callers abort -> shared upstream signal IS aborted
      const gate2 = createDeferred<string>();
      let allAborted = false;
      const ac1 = new AbortController();
      const ac2 = new AbortController();

      const q1 = cache.getOrRefresh(
        'abort-all',
        (sharedSignal) => {
          sharedSignal?.addEventListener('abort', () => {
            allAborted = true;
            gate2.reject(new Error('upstream cancelled'));
          });
          return gate2.promise;
        },
        { signal: ac1.signal }
      );
      const q2 = cache.getOrRefresh('abort-all', async () => 'unused', { signal: ac2.signal });

      ac1.abort();
      await expect(q1).rejects.toThrow('Request aborted by caller');
      expect(allAborted).toBe(false);

      ac2.abort();
      await expect(q2).rejects.toThrow('Request aborted by caller');
      expect(allAborted).toBe(true);
      await Promise.resolve();
      expect(cache.getInFlightCount()).toBe(0);

      cache.shutdown();
    });

    it('[Finding 12] invalidate(/.../g) does not skip alternating keys and keyEpochs stays bounded', () => {
      const cache = new CacheManager({ defaultTTL: 60_000, maxEntries: 50 });
      cache.set('model:a', 1);
      cache.set('model:b', 2);
      cache.set('model:c', 3);
      cache.set('model:d', 4);
      cache.set('other:x', 5);

      const globalRegex = /model:/g;
      const removed = cache.invalidate(globalRegex);
      expect(removed).toBe(4);
      expect(cache.get('model:a')).toBeNull();
      expect(cache.get('model:b')).toBeNull();
      expect(cache.get('model:c')).toBeNull();
      expect(cache.get('model:d')).toBeNull();
      expect(cache.get('other:x')).toBe(5);

      // Deleting nonexistent keys must NOT leak keyEpochs
      for (let i = 0; i < 500; i++) {
        expect(cache.delete(`never-existed-${i}`)).toBe(false);
      }
      expect(cache.getKeyEpochCount()).toBeLessThanOrEqual(4);

      // Repeatedly setting & deleting thousands of distinct keys stays bounded & monotonic
      let prevHotEpoch = cache.getKeyEpoch('hot-monotone');
      for (let i = 0; i < 1500; i++) {
        const k = `ephemeral-${i}`;
        cache.set(k, i);
        cache.delete(k);
        const curHotEpoch = cache.getKeyEpoch('hot-monotone');
        expect(curHotEpoch).toBeGreaterThanOrEqual(prevHotEpoch);
        prevHotEpoch = curHotEpoch;
      }
      expect(cache.getKeyEpochCount()).toBeLessThanOrEqual(1000);

      // clear() compacts keyEpochs to 0 while strictly increasing epoch
      const beforeClear = cache.getKeyEpoch('hot-monotone');
      cache.clear();
      expect(cache.getKeyEpochCount()).toBe(0);
      expect(cache.getKeyEpoch('hot-monotone')).toBeGreaterThan(beforeClear);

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
      const sampleModel = makeValidUnifiedModel('openai/gpt-4o');

      const ok = store.save(
        {
          all_models: {
            data: [sampleModel],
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
      expect(loaded!.store.all_models.data).toEqual([sampleModel]);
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

    it('[Finding 4] blocks symlinked cacheDir on load/save/delete/quarantine and intermediate parent symlink on save', () => {
      const victimDir = join(dir, 'victim');
      mkdirSync(victimDir, { mode: 0o700 });
      const victimFile = join(victimDir, 'cache.json');
      writeFileSync(victimFile, '{corrupt json inside victim}', 'utf-8');

      // 4a. cacheDir itself is a symlink -> victimDir
      const linkedCacheDir = join(dir, 'cache-dir-link');
      symlinkSync(victimDir, linkedCacheDir);

      const store = new FileStore(join(linkedCacheDir, 'cache.json'), { now: () => 1_700_000_000_000 });
      expect(store.load()).toBeNull();
      // Victim file must NOT have been read or quarantined
      expect(readdirSync(victimDir)).toEqual(['cache.json']);
      expect(readFileSync(victimFile, 'utf-8')).toBe('{corrupt json inside victim}');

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
      expect(readFileSync(victimFile, 'utf-8')).toBe('{corrupt json inside victim}');

      expect(store.delete()).toBe(false);
      expect(existsSync(victimFile)).toBe(true);

      // 4b. Intermediate parent directory is a symlink (`parent-link/sub/cache.json`)
      const outsideDir = join(dir, 'outside');
      mkdirSync(outsideDir, { mode: 0o700 });
      const parentLink = join(dir, 'parent-link');
      symlinkSync(outsideDir, parentLink);

      const nestedStore = new FileStore(join(parentLink, 'sub', 'cache.json'));
      expect(
        nestedStore.save(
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
      // Intermediate `sub` directory must NEVER have been created outside!
      expect(existsSync(join(outsideDir, 'sub'))).toBe(false);
    });

    it('[Finding 5] validates typed persisted cache data, strips nested prototype keys, and quarantines tampered payloads', async () => {
      const nowMs = 1_700_000_000_000;
      const tamperedPath = join(dir, 'tampered.json');
      writeFileSync(
        tamperedPath,
        JSON.stringify({
          store: {
            all_models: {
              data: 'NOT_AN_ARRAY',
              created_at: nowMs,
              expires_at: nowMs + 60_000,
              source: 'merged',
            },
          },
          metadata: {},
        }),
        'utf-8'
      );

      // Tampered snapshot is quarantined as a clean miss -> MCP tools recover from upstream without crashing
      const cache = new CacheManager({
        defaultTTL: 60_000,
        persistPath: tamperedPath,
        now: () => nowMs,
      });
      expect(cache.get('all_models')).toBeNull();
      expect(readdirSync(dir).some((f) => f.startsWith('tampered.json.corrupt-'))).toBe(true);

      const service = new ModelService({
        aaClient: createMockAAClient() as unknown as ArtificialAnalysisClient,
        orClient: createMockORClient() as unknown as OpenRouterClient,
        cache,
      });
      const res = await dispatchToolCall('list_models', {}, { modelService: service, cache });
      expect(res.isError).toBeUndefined();
      cache.shutdown();

      // Nested __proto__ / constructor / prototype keys inside generic entry.data are stripped recursively
      const nestedProtoPath = join(dir, 'nested-proto.json');
      writeFileSync(
        nestedProtoPath,
        `{"store":{"custom":{"data":{"nested":{"__proto__":{"evil":1},"constructor":{"evil":2},"safe":42}},"created_at":${nowMs},"expires_at":${nowMs + 60_000},"source":"merged"}},"metadata":{}}`,
        'utf-8'
      );
      const store = new FileStore(nestedProtoPath, { now: () => nowMs });
      const loaded = store.load();
      expect(loaded).not.toBeNull();
      const nested = (loaded!.store.custom.data as { nested: Record<string, unknown> }).nested;
      expect(Object.keys(nested)).toEqual(['safe']);
      expect(nested.safe).toBe(42);
      expect(({} as Record<string, unknown>).evil).toBeUndefined();
    });

    it('[Finding 7] loadKey quarantines corrupt JSON, does NOT quarantine valid expired entries, and bounds quarantine count', () => {
      let nowMs = 1_700_000_000_000;
      const store = new FileStore(join(dir, 'cache.json'), {
        now: () => nowMs,
        maxQuarantineFiles: 3,
      });

      // 1. Corrupt JSON per-key file IS quarantined
      const corruptTarget = store.resolveKeyPath('corrupt_key');
      writeFileSync(corruptTarget, '{not-valid-json', 'utf-8');
      expect(store.loadKey('corrupt_key')).toBeNull();
      expect(existsSync(corruptTarget)).toBe(false);
      expect(readdirSync(dir).filter((f) => f.includes('.corrupt-'))).toHaveLength(1);

      // 2. Valid EXPIRED per-key entry is NOT quarantined as .corrupt-*
      const expTarget = store.resolveKeyPath('expired_key');
      writeFileSync(
        expTarget,
        JSON.stringify({
          data: { ok: true },
          created_at: nowMs - 10_000,
          expires_at: nowMs - 1_000,
          source: 'merged',
        }),
        'utf-8'
      );
      expect(store.loadKey('expired_key')).toBeNull();
      expect(readdirSync(dir).some((f) => f.includes('expired_key') && f.includes('.corrupt-'))).toBe(
        false
      );

      // 3. Repeated corruptions are capped at maxQuarantineFiles (3)
      for (let i = 0; i < 6; i++) {
        nowMs += 1000;
        const p = store.resolveKeyPath(`bad_${i}`);
        writeFileSync(p, '{broken', 'utf-8');
        expect(store.loadKey(`bad_${i}`)).toBeNull();
      }
      expect(readdirSync(dir).filter((f) => f.includes('.corrupt-')).length).toBeLessThanOrEqual(3);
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

    it('[Finding 9] preserves stale AA benchmarks on transient non-RateLimit AA outage and uses degraded TTL', async () => {
      let nowMs = 1_000_000;
      const aaMock = createMockAAClient();
      const orMock = createMockORClient();
      const cache = new CacheManager({
        defaultTTL: 4 * 60 * 60 * 1000,
        staleGraceMs: 24 * 60 * 60 * 1000,
        now: () => nowMs,
      });
      const service = new ModelService({
        aaClient: aaMock as unknown as ArtificialAnalysisClient,
        orClient: orMock as unknown as OpenRouterClient,
        cache,
      });

      const initial = await service.getAllModels();
      const initialGpt = initial.find((m) => m.id === 'openai/gpt-4o');
      expect(initialGpt?.benchmarks?.intelligence_index).toBe(87);
      expect(initialGpt?.sources).toEqual({ artificial_analysis: true, openrouter: true });

      // Expire 4h TTL, then simulate transient AA HTTP 503 while OR succeeds
      nowMs += 4 * 60 * 60 * 1000 + 1000;
      aaMock.getModels.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'));

      const duringOutage = await service.getAllModels();
      const outageGpt = duringOutage.find((m) => m.id === 'openai/gpt-4o');
      expect(outageGpt?.benchmarks?.intelligence_index).toBe(87);
      expect(outageGpt?.sources).toEqual({ artificial_analysis: true, openrouter: true });

      // Degraded TTL should expire well before 4 hours (after 6 minutes, fresh AA fetch runs)
      nowMs += 6 * 60 * 1000;
      await service.getAllModels();
      expect(aaMock.getModels).toHaveBeenCalledTimes(3);

      cache.shutdown();
    });

    it('[Finding 15] queryModels excludes models with NaN or negative price/context under numeric filters', async () => {
      const cache = new CacheManager({ defaultTTL: 60_000 });
      const good = makeValidUnifiedModel('openai/good');
      const nanModel: UnifiedModel = {
        ...makeValidUnifiedModel('openai/nan'),
        pricing: { input: Number.NaN, output: Number.NaN, currency: 'USD' },
        context_window: Number.NaN,
      };
      const negModel: UnifiedModel = {
        ...makeValidUnifiedModel('openai/neg'),
        pricing: { input: -5, output: -5, currency: 'USD' },
        context_window: -100,
      };
      cache.set('all_models', [good, nanModel, negModel], 60_000, 'merged');

      const service = new ModelService({
        aaClient: createMockAAClient() as unknown as ArtificialAnalysisClient,
        orClient: createMockORClient() as unknown as OpenRouterClient,
        cache,
      });

      const byPrice = await service.queryModels({ maxPrice: 20 });
      expect(byPrice.map((m) => m.id)).toEqual(['openai/good']);

      const byContext = await service.queryModels({ minContext: 1000 });
      expect(byContext.map((m) => m.id)).toEqual(['openai/good']);

      cache.shutdown();
    });
  });
});
