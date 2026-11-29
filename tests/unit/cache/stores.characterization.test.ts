import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MemoryStore } from '../../../src/cache/memory-store.js';
import { FileStore } from '../../../src/cache/file-store.js';

describe('MemoryStore & FileStore Characterization', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('MemoryStore', () => {
    it('supports set/get/getEntry/has/delete/keys/size/prune/export/import', () => {
      const store = new MemoryStore();
      store.set('a', { v: 1 }, 1000, 'merged');
      store.set('b', { v: 2 }, 5000, 'openrouter');

      expect(store.size()).toBe(2);
      expect(store.keys()).toEqual(['a', 'b']);
      expect(store.has('a')).toBe(true);
      expect(store.getEntry<{ v: number }>('a')?.source).toBe('merged');

      vi.advanceTimersByTime(2000);
      expect(store.prune()).toBe(1);
      expect(store.get('a')).toBeNull();
      expect(store.get('b')).toEqual({ v: 2 });

      const exported = store.export();
      const store2 = new MemoryStore();
      expect(store2.import(exported)).toBe(1);
      expect(store2.get('b')).toEqual({ v: 2 });

      expect(store2.delete('b')).toBe(true);
      store2.clear();
      expect(store2.size()).toBe(0);
    });
  });

  describe('FileStore load behavior', () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'mi-mcp-filestore-'));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('returns null when file does not exist', () => {
      const fsStore = new FileStore(join(dir, 'missing.json'));
      expect(fsStore.load()).toBeNull();
    });

    it('loads valid entries and filters expired entries', () => {
      const filePath = join(dir, 'cache.json');
      const now = Date.now();
      writeFileSync(
        filePath,
        JSON.stringify({
          store: {
            fresh: { data: 42, created_at: now, expires_at: now + 60000, source: 'merged' },
            expired: { data: 99, created_at: now - 2000, expires_at: now - 1000, source: 'merged' },
          },
          metadata: {
            last_full_refresh: now,
            aa_requests_today: 5,
            aa_requests_reset_at: now + 86400000,
            total_models: 1,
            cache_hits: 10,
            cache_misses: 2,
          },
          persisted_at: now,
        }),
        'utf-8'
      );

      const fsStore = new FileStore(filePath);
      const loaded = fsStore.load();
      expect(loaded).not.toBeNull();
      expect(Object.keys(loaded!.store)).toEqual(['fresh']);
      expect(loaded!.metadata.aa_requests_today).toBe(5);
    });

    it('returns null gracefully on corrupt JSON', () => {
      const filePath = join(dir, 'corrupt.json');
      writeFileSync(filePath, '{not valid json', 'utf-8');
      const fsStore = new FileStore(filePath);
      expect(fsStore.load()).toBeNull();
    });
  });
});
