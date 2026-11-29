import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { CacheEntry, CacheMetadata } from '../types/cache.js';
import { CACHE_DEFAULTS } from '../core/cache-state.js';
import { validatePersistedCachePayload } from '../core/validators.js';
import { getErrorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

interface PersistedCache {
  store: Record<string, CacheEntry<unknown>>;
  metadata: CacheMetadata;
  persisted_at: number;
}

export interface FileStoreOptions {
  maxFileSizeBytes?: number;
  maxEntries?: number;
  now?: () => number;
}

const O_NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;

/**
 * Derive a deterministic, traversal-proof filename for an arbitrary cache key.
 * Eliminates `../`, NUL bytes, path separators, and OS reserved names.
 */
export function sanitizeCacheKeyToFilename(key: string): string {
  if (key.includes('\0')) {
    throw new Error('Cache key must not contain NUL bytes');
  }
  const digest = createHash('sha256').update(key, 'utf-8').digest('hex');
  const safePrefix = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return safePrefix ? `${safePrefix}-${digest.slice(0, 32)}.json` : `key-${digest.slice(0, 32)}.json`;
}

/**
 * File-based cache persistence layer (sole owner of `node:fs` across `src/`).
 * Enforces path confinement, symlink rejection, bounded reads, corrupt-file quarantine,
 * and durable atomic temp-write (`O_EXCL` + `fsync` + `rename` + parent-dir `fsync`).
 */
export class FileStore {
  private readonly filePath: string;
  private readonly confinedDir: string;
  private readonly maxFileSizeBytes: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(path: string, options: FileStoreOptions = {}) {
    if (typeof path !== 'string' || path.trim().length === 0) {
      throw new Error('Cache file path must be a non-empty string');
    }
    if (path.includes('\0')) {
      throw new Error('Cache file path must not contain NUL bytes');
    }

    this.filePath = resolve(path);
    this.confinedDir = dirname(this.filePath);
    this.maxFileSizeBytes = Math.max(
      1024,
      Math.floor(options.maxFileSizeBytes ?? CACHE_DEFAULTS.maxFileSizeBytes)
    );
    this.maxEntries = Math.max(
      1,
      Math.floor(options.maxEntries ?? CACHE_DEFAULTS.maxEntries)
    );
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Resolve a per-key file path strictly confined within the store's directory.
   */
  resolveKeyPath(key: string): string {
    const filename = sanitizeCacheKeyToFilename(key);
    const candidate = resolve(this.confinedDir, filename);
    const prefix = this.confinedDir.endsWith(sep)
      ? this.confinedDir
      : `${this.confinedDir}${sep}`;
    if (!candidate.startsWith(prefix)) {
      throw new Error('Resolved cache key path escaped confined cache directory');
    }
    return candidate;
  }

  /**
   * Load snapshot cache from disk with symlink/size checks and schema validation.
   * Returns null if file doesn't exist, exceeds bounds, or is corrupt (quarantining corrupt JSON).
   */
  load(): { store: Record<string, CacheEntry<unknown>>; metadata: CacheMetadata } | null {
    const rawText = this.readFileBounded(this.filePath);
    if (rawText === null) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      logger.warn('Corrupt cache JSON on disk, quarantining file', {
        error: getErrorMessage(error),
      });
      this.quarantineCorruptFile(this.filePath);
      return null;
    }

    const validated = validatePersistedCachePayload(parsed, this.now(), this.maxEntries);
    if (!validated.ok) {
      logger.warn('Invalid cache schema on disk, quarantining file', {
        field: validated.field,
        reason: validated.message,
      });
      this.quarantineCorruptFile(this.filePath);
      return null;
    }

    logger.info('Loaded cache from disk', {
      validEntries: Object.keys(validated.value.store).length,
      expiredEntries: validated.value.expiredCount,
    });

    return {
      store: validated.value.store,
      metadata: validated.value.metadata,
    };
  }

  /**
   * Persist snapshot cache atomically to disk.
   */
  save(
    store: Record<string, CacheEntry<unknown>>,
    metadata: CacheMetadata
  ): boolean {
    const payload: PersistedCache = {
      store,
      metadata,
      persisted_at: this.now(),
    };

    const ok = this.writeAtomicJson(this.filePath, payload);
    if (ok) {
      logger.debug('Persisted cache to disk', {
        entries: Object.keys(store).length,
      });
    }
    return ok;
  }

  /**
   * Persist a single confined cache key entry atomically inside the cache directory.
   */
  saveKey(key: string, entry: CacheEntry<unknown>): boolean {
    try {
      const target = this.resolveKeyPath(key);
      return this.writeAtomicJson(target, entry);
    } catch (error) {
      logger.error('Failed to persist cache key', { error: getErrorMessage(error) });
      return false;
    }
  }

  /**
   * Load a single confined cache key entry safely.
   */
  loadKey(key: string): CacheEntry<unknown> | null {
    try {
      const target = this.resolveKeyPath(key);
      const rawText = this.readFileBounded(target);
      if (rawText === null) {
        return null;
      }
      const parsed: unknown = JSON.parse(rawText);
      const validated = validatePersistedCachePayload(
        { store: { item: parsed }, metadata: {} },
        this.now(),
        1
      );
      if (!validated.ok || !validated.value.store.item) {
        this.quarantineCorruptFile(target);
        return null;
      }
      return validated.value.store.item;
    } catch (error) {
      logger.warn('Failed to load cache key', { error: getErrorMessage(error) });
      return null;
    }
  }

  /**
   * Delete the snapshot cache file safely (refusing to unlink symlinks).
   */
  delete(): boolean {
    return this.safeUnlink(this.filePath);
  }

  /**
   * Delete a confined per-key cache file safely.
   */
  deleteKey(key: string): boolean {
    try {
      const target = this.resolveKeyPath(key);
      return this.safeUnlink(target);
    } catch {
      return false;
    }
  }

  private ensureConfinedDir(): string {
    mkdirSync(this.confinedDir, { recursive: true, mode: 0o700 });
    const dirStat = lstatSync(this.confinedDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error('Cache directory must be a real directory, not a symlink');
    }
    return realpathSync(this.confinedDir);
  }

  private assertTargetNotSymlink(targetPath: string): void {
    try {
      const stat = lstatSync(targetPath);
      if (stat.isSymbolicLink()) {
        throw new Error('Refusing to operate on symbolic link cache file');
      }
      if (!stat.isFile()) {
        throw new Error('Cache target path is not a regular file');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw error;
    }
  }

  private readFileBounded(targetPath: string): string | null {
    let fd: number | null = null;
    try {
      const preStat = lstatSync(targetPath);
      if (preStat.isSymbolicLink()) {
        logger.warn('Refusing to read symbolic link cache file');
        return null;
      }
      if (!preStat.isFile()) {
        logger.warn('Refusing to read non-regular cache file');
        return null;
      }
      if (preStat.size > this.maxFileSizeBytes) {
        logger.warn('Cache file exceeds maximum allowed size', {
          sizeBytes: preStat.size,
          maxBytes: this.maxFileSizeBytes,
        });
        return null;
      }

      fd = openSync(targetPath, fsConstants.O_RDONLY | O_NOFOLLOW_FLAG);
      const fdStat = fstatSync(fd);
      if (!fdStat.isFile() || fdStat.size > this.maxFileSizeBytes) {
        logger.warn('Cache file failed post-open safety check');
        return null;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      const chunkSize = Math.min(65536, this.maxFileSizeBytes);
      const scratch = Buffer.allocUnsafe(chunkSize);

      while (true) {
        const bytesRead = readSync(fd, scratch, 0, chunkSize, null);
        if (bytesRead === 0) {
          break;
        }
        totalBytes += bytesRead;
        if (totalBytes > this.maxFileSizeBytes) {
          logger.warn('Cache file exceeded maximum size while reading');
          return null;
        }
        chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
      }

      return Buffer.concat(chunks, totalBytes).toString('utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        logger.debug('Cache file does not exist');
        return null;
      }
      logger.warn('Failed to read cache file', { error: getErrorMessage(error) });
      return null;
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Best-effort close
        }
      }
    }
  }

  private writeAtomicJson(targetPath: string, payload: unknown): boolean {
    let tempPath: string | null = null;
    let fd: number | null = null;

    try {
      const realDir = this.ensureConfinedDir();
      this.assertTargetNotSymlink(targetPath);

      const serialized = JSON.stringify(payload, null, 2);
      const buffer = Buffer.from(serialized, 'utf-8');
      if (buffer.byteLength > this.maxFileSizeBytes) {
        throw new Error('Serialized cache payload exceeds maximum file size limit');
      }

      const rand = randomBytes(8).toString('hex');
      tempPath = join(realDir, `.${basename(targetPath)}.tmp-${process.pid}-${rand}`);

      // Exclusive create with restrictive 0o600 permissions & symlink refusal
      fd = openSync(
        tempPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW_FLAG,
        0o600
      );

      let offset = 0;
      while (offset < buffer.byteLength) {
        const written = writeSync(fd, buffer, offset, buffer.byteLength - offset);
        if (written <= 0) {
          throw new Error('Short write while persisting cache temp file');
        }
        offset += written;
      }

      fsyncSync(fd);
      closeSync(fd);
      fd = null;

      // Re-verify target is not a symlink right before atomic rename
      this.assertTargetNotSymlink(targetPath);
      const finalPath = join(realDir, basename(targetPath));
      renameSync(tempPath, finalPath);
      tempPath = null;

      // Best-effort parent directory fsync for crash durability
      this.fsyncDirectory(realDir);

      return true;
    } catch (error) {
      logger.error('Failed to persist cache to disk', { error: getErrorMessage(error) });
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Best-effort cleanup
        }
      }
      if (tempPath !== null) {
        try {
          unlinkSync(tempPath);
        } catch {
          // Best-effort cleanup
        }
      }
      return false;
    }
  }

  private fsyncDirectory(dirPath: string): void {
    let dirFd: number | null = null;
    try {
      dirFd = openSync(dirPath, fsConstants.O_RDONLY);
      fsyncSync(dirFd);
    } catch {
      // Some platforms/filesystems do not permit fsync on directory FDs
    } finally {
      if (dirFd !== null) {
        try {
          closeSync(dirFd);
        } catch {
          // Best-effort close
        }
      }
    }
  }

  private quarantineCorruptFile(targetPath: string): void {
    try {
      const stat = lstatSync(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        return;
      }
      const quarantinePath = `${targetPath}.corrupt-${this.now()}-${randomBytes(4).toString('hex')}`;
      renameSync(targetPath, quarantinePath);
    } catch {
      // Best-effort quarantine
    }
  }

  private safeUnlink(targetPath: string): boolean {
    try {
      const stat = lstatSync(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        logger.warn('Refusing to unlink non-regular or symlink cache file');
        return false;
      }
      unlinkSync(targetPath);
      logger.info('Deleted cache file');
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false;
      }
      logger.error('Failed to delete cache file', { error: getErrorMessage(error) });
      return false;
    }
  }
}
