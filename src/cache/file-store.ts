import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import type { CacheEntry, CacheMetadata } from '../types/cache.js';
import { CACHE_DEFAULTS } from '../core/cache-state.js';
import { isForbiddenKey, validatePersistedCachePayload } from '../core/validators.js';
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
  maxQuarantineFiles?: number;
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
  private readonly maxQuarantineFiles: number;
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
    this.maxQuarantineFiles = Math.max(
      1,
      Math.floor(options.maxQuarantineFiles ?? CACHE_DEFAULTS.maxQuarantineFiles)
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
   * Quarantines genuinely corrupt/schema-invalid files, while treating valid expired
   * entries as clean expirations without quarantine.
   */
  loadKey(key: string): CacheEntry<unknown> | null {
    if (typeof key !== 'string' || key.length === 0 || isForbiddenKey(key)) {
      return null;
    }

    let target: string;
    try {
      target = this.resolveKeyPath(key);
    } catch (error) {
      logger.warn('Failed to resolve cache key path', { error: getErrorMessage(error) });
      return null;
    }

    const rawText = this.readFileBounded(target);
    if (rawText === null) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      logger.warn('Corrupt cache key JSON on disk, quarantining file', {
        error: getErrorMessage(error),
      });
      this.quarantineCorruptFile(target);
      return null;
    }

    const storeEnvelope: Record<string, unknown> = {};
    storeEnvelope[key] = parsed;
    const validated = validatePersistedCachePayload(
      { store: storeEnvelope, metadata: {} },
      this.now(),
      1
    );

    if (!validated.ok) {
      logger.warn('Invalid cache key schema on disk, quarantining file', {
        field: validated.field,
        reason: validated.message,
      });
      this.quarantineCorruptFile(target);
      return null;
    }

    if (validated.value.expiredCount > 0) {
      // Valid expired entry: unlink cleanly without creating .corrupt-* quarantine files
      this.safeUnlink(target);
      return null;
    }

    return validated.value.store[key] ?? null;
  }

  /**
   * Delete the snapshot cache file safely (refusing to unlink symlinks or traverse symlink dirs).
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

  /**
   * Walk every ancestor component of `this.confinedDir` from filesystem root downward,
   * rejecting any symbolic link or non-directory component BEFORE creating subdirectories
   * or performing any file I/O.
   */
  private assertConfinedDirNoSymlinks(createIfMissing: boolean): string | null {
    const parsedPath = parse(this.confinedDir);
    const root = parsedPath.root;
    const rel = this.confinedDir.slice(root.length);
    const segments = rel.split(sep).filter((s) => s.length > 0);

    let current = root;
    for (const segment of segments) {
      current = join(current, segment);
      let stat: ReturnType<typeof lstatSync> | null = null;
      try {
        stat = lstatSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          if (!createIfMissing) {
            return null;
          }
          try {
            mkdirSync(current, { mode: 0o700 });
          } catch (mkErr) {
            if ((mkErr as NodeJS.ErrnoException).code !== 'EEXIST') {
              throw mkErr;
            }
          }
          stat = lstatSync(current);
        } else {
          throw error;
        }
      }

      if (stat.isSymbolicLink()) {
        // On macOS, /tmp -> private/tmp and /var -> private/var are OS-level canonical root links
        const isDarwinRootLink =
          process.platform === 'darwin' &&
          (current === '/tmp' || current === '/var') &&
          readlinkSync(current) === `private${current}`;
        if (!isDarwinRootLink) {
          throw new Error('Cache directory path must not traverse symbolic links');
        }
      } else if (!stat.isDirectory()) {
        throw new Error('Cache directory path component is not a directory');
      }
    }

    const leafStat = lstatSync(this.confinedDir);
    if (leafStat.isSymbolicLink() || !leafStat.isDirectory()) {
      throw new Error('Cache directory must be a real directory, not a symlink');
    }

    return realpathSync(this.confinedDir);
  }

  private ensureConfinedDir(): string {
    const realDir = this.assertConfinedDirNoSymlinks(true);
    if (!realDir) {
      throw new Error('Failed to create confined cache directory');
    }
    return realDir;
  }

  private resolveValidatedTargetInDir(targetPath: string, realDir: string): string {
    if (dirname(targetPath) !== this.confinedDir) {
      throw new Error('Target cache path escaped confined cache directory');
    }
    return join(realDir, basename(targetPath));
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
      const realDir = this.assertConfinedDirNoSymlinks(false);
      if (realDir === null) {
        return null;
      }
      const safeTarget = this.resolveValidatedTargetInDir(targetPath, realDir);

      const preStat = lstatSync(safeTarget);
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

      fd = openSync(safeTarget, fsConstants.O_RDONLY | O_NOFOLLOW_FLAG);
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
      const safeTarget = this.resolveValidatedTargetInDir(targetPath, realDir);
      this.assertTargetNotSymlink(safeTarget);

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

      // Re-verify ancestor dirs and target are not symlinks right before atomic rename
      const verifiedDir = this.assertConfinedDirNoSymlinks(false);
      if (!verifiedDir || verifiedDir !== realDir) {
        throw new Error('Cache directory changed or became invalid before commit');
      }
      this.assertTargetNotSymlink(safeTarget);
      renameSync(tempPath, safeTarget);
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
      const realDir = this.assertConfinedDirNoSymlinks(false);
      if (realDir === null) {
        return;
      }
      const safeTarget = this.resolveValidatedTargetInDir(targetPath, realDir);
      const stat = lstatSync(safeTarget);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        return;
      }
      const quarantineName = `${basename(safeTarget)}.corrupt-${this.now()}-${randomBytes(4).toString('hex')}`;
      const quarantinePath = join(realDir, quarantineName);
      renameSync(safeTarget, quarantinePath);
      this.pruneQuarantineFiles(realDir);
    } catch {
      // Best-effort quarantine
    }
  }

  private pruneQuarantineFiles(realDir: string): void {
    try {
      const entries = readdirSync(realDir)
        .filter((name) => name.includes('.corrupt-'))
        .map((name) => {
          const full = join(realDir, name);
          try {
            const st = lstatSync(full);
            if (st.isSymbolicLink() || !st.isFile()) {
              return null;
            }
            const match = /\.corrupt-(\d+)-/.exec(name);
            const stamp = match ? Number.parseInt(match[1], 10) : st.mtimeMs;
            return { full, name, stamp, mtimeMs: st.mtimeMs };
          } catch {
            return null;
          }
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => a.stamp - b.stamp || a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : 1));

      const excess = entries.length - this.maxQuarantineFiles;
      for (let i = 0; i < excess; i++) {
        try {
          unlinkSync(entries[i].full);
        } catch {
          // Best-effort prune
        }
      }
    } catch {
      // Best-effort prune
    }
  }

  private safeUnlink(targetPath: string): boolean {
    try {
      const realDir = this.assertConfinedDirNoSymlinks(false);
      if (realDir === null) {
        return false;
      }
      const safeTarget = this.resolveValidatedTargetInDir(targetPath, realDir);
      const stat = lstatSync(safeTarget);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        logger.warn('Refusing to unlink non-regular or symlink cache file');
        return false;
      }
      unlinkSync(safeTarget);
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
