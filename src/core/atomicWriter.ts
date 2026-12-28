// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { constants as fsConstants, promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { VscodeLikeUri } from './fileAccessor';

export interface VscodeWritableFs {
  writeFile(uri: VscodeLikeUri, content: Uint8Array): Thenable<void>;
}

export interface AtomicFileHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface AtomicFileStat {
  size: number;
  mtimeMs: number;
}

export interface AtomicFsOps {
  open(path: string, flags: string, mode?: number): Promise<AtomicFileHandle>;
  copyFile(src: string, dest: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  rm(path: string, options?: { force?: boolean }): Promise<void>;
  stat(path: string): Promise<AtomicFileStat>;
}

export interface AtomicWriteOptions {
  createBackup?: boolean;
  backupAlreadyCreated?: boolean;
  vfs?: VscodeWritableFs;
  fsOps?: Partial<AtomicFsOps>;
  onTempCreated?: (path: string) => void;
  onTempFinished?: (path: string) => void;
}

export interface AtomicWriteResult {
  backupPath?: string;
  savedStat?: AtomicFileStat;
}

export interface SqliteSidecarInfo {
  path: string;
  size: number;
}

export interface SqliteWalSidecarStatus {
  hasActiveSidecar: boolean;
  sidecars: SqliteSidecarInfo[];
}

const RENAME_RETRY_DELAYS_MS = [80, 160] as const;
const ORPHAN_TMP_PREFIXES = ['.ufv-tmp-', '.ufv-bak-tmp-'] as const;
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-journal', '-shm'] as const;
const MAX_AUTO_BACKUP_BYTES = 100 * 1024 * 1024;

const defaultFsOps: AtomicFsOps = {
  async open(path: string, flags: string, mode?: number): Promise<AtomicFileHandle> {
    const handle = await fs.open(path, flags, mode);
    return {
      writeFile: (data: Uint8Array) => handle.writeFile(data),
      sync: () => handle.sync(),
      close: () => handle.close(),
    };
  },
  copyFile: (src: string, dest: string) => fs.copyFile(src, dest, fsConstants.COPYFILE_EXCL),
  rename: (oldPath: string, newPath: string) => fs.rename(oldPath, newPath),
  rm: (path: string, options?: { force?: boolean }) => fs.rm(path, options),
  async stat(path: string): Promise<AtomicFileStat> {
    const s = await fs.stat(path);
    return { size: s.size, mtimeMs: s.mtimeMs };
  },
};

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isTransientRenameError(err: unknown): boolean {
  const code = getErrorCode(err);
  return code === 'EBUSY' || code === 'EPERM';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithRetry(fsOps: AtomicFsOps, oldPath: string, newPath: string): Promise<void> {
  const maxAttempts = RENAME_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fsOps.rename(oldPath, newPath);
      return;
    } catch (err) {
      if (!isTransientRenameError(err) || attempt === maxAttempts - 1) {
        throw err;
      }
      await delay(RENAME_RETRY_DELAYS_MS[attempt]);
    }
  }
}

async function writeBackupAtomically(
  targetPath: string,
  fsOps: AtomicFsOps,
  callbacks: Pick<AtomicWriteOptions, 'onTempCreated' | 'onTempFinished'>,
): Promise<string | undefined> {
  try {
    await fsOps.stat(targetPath);
  } catch (err) {
    if (getErrorCode(err) === 'ENOENT') {
      return undefined;
    }
    throw err;
  }

  const backupPath = `${targetPath}.bak`;
  const bakTempPath = join(dirname(targetPath), `.ufv-bak-tmp-${randomUUID()}`);
  let handle: AtomicFileHandle | null = null;
  let copied = false;
  let tempOnDisk = true;
  callbacks.onTempCreated?.(bakTempPath);

  try {
    await fsOps.copyFile(targetPath, bakTempPath);
    copied = true;
    handle = await fsOps.open(bakTempPath, 'r+');
    await handle.sync();
    await handle.close();
    handle = null;

    await renameWithRetry(fsOps, bakTempPath, backupPath);
    tempOnDisk = false;
    return backupPath;
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    try {
      await fsOps.rm(bakTempPath, { force: true });
      tempOnDisk = false;
    } catch {
      // Leave tempOnDisk true so caller retains orphan tracking for recovery.
    }
    if (!copied && getErrorCode(err) === 'ENOENT') {
      return undefined;
    }
    throw err;
  } finally {
    if (!tempOnDisk) {
      callbacks.onTempFinished?.(bakTempPath);
    }
  }
}

function isSafeOrphanTempPath(filePath: string): boolean {
  const name = basename(filePath);
  return ORPHAN_TMP_PREFIXES.some((prefix) => name.startsWith(prefix) && name.length > prefix.length);
}

/**
 * Atomically writes bytes to disk:
 * - For local `file://`: optional atomic `.bak` backup (copy to `.ufv-bak-tmp-<uuid>`,
 *   fsync, rename to `.bak`) on first save, then write `.ufv-tmp-<uuid>`, fsync,
 *   and rename to `targetPath` with short retries on Windows `EBUSY`/`EPERM`.
 * - For remote/WSL/web virtual FS: delegates to `vscode.workspace.fs.writeFile`.
 */
export async function atomicWriteBytes(
  uri: VscodeLikeUri,
  bytes: Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<AtomicWriteResult> {
  if (uri.scheme !== 'file' || !uri.fsPath) {
    if (!options.vfs) {
      throw new Error(`Cannot write non-local URI "${uri.scheme}" without vscode.workspace.fs.`);
    }
    await options.vfs.writeFile(uri, bytes);
    return {};
  }

  const fsOps: AtomicFsOps = { ...defaultFsOps, ...options.fsOps };
  const targetPath = uri.fsPath;
  const dir = dirname(targetPath);
  let backupPath: string | undefined;

  if (options.createBackup && !options.backupAlreadyCreated) {
    backupPath = await writeBackupAtomically(targetPath, fsOps, options);
  }

  const tempPath = join(dir, `.ufv-tmp-${randomUUID()}`);
  let handle: AtomicFileHandle | null = null;
  let renamed = false;
  let tempOnDisk = true;
  options.onTempCreated?.(tempPath);

  try {
    handle = await fsOps.open(tempPath, 'w', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;

    await renameWithRetry(fsOps, tempPath, targetPath);
    renamed = true;
    tempOnDisk = false;
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    if (!renamed) {
      try {
        await fsOps.rm(tempPath, { force: true });
        tempOnDisk = false;
      } catch {
        // Leave tempOnDisk true so caller retains orphan tracking for recovery.
      }
    }
    throw err;
  } finally {
    if (!tempOnDisk) {
      options.onTempFinished?.(tempPath);
    }
  }

  let savedStat: AtomicFileStat | undefined;
  try {
    const stat = await fsOps.stat(targetPath);
    savedStat = { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    savedStat = undefined;
  }

  return { backupPath, savedStat };
}

/**
 * Safely deletes existing orphan `.ufv-tmp-*` and `.ufv-bak-tmp-*` files.
 * Refuses to delete directories, symlinks, or files without those exact prefixes.
 */
export async function sweepOrphanTmpFiles(paths: string[]): Promise<string[]> {
  const cleaned: string[] = [];
  const seen = new Set<string>();

  for (const candidate of paths) {
    if (typeof candidate !== 'string' || candidate.length === 0 || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    if (!isSafeOrphanTempPath(candidate)) {
      continue;
    }
    try {
      const stat = await fs.lstat(candidate);
      if (!stat.isFile()) {
        continue;
      }
      await fs.unlink(candidate);
      cleaned.push(candidate);
    } catch {
      // Ignore missing, locked, or inaccessible orphan files.
    }
  }

  return cleaned;
}

/**
 * Checks for non-empty SQLite sidecar files (`-wal`, `-journal`, `-shm`).
 * Empty (0-byte) or missing sidecars are ignored.
 */
export async function checkSqliteWalSidecars(localFsPath: string): Promise<SqliteWalSidecarStatus> {
  const sidecars: SqliteSidecarInfo[] = [];

  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    const sidecarPath = `${localFsPath}${suffix}`;
    try {
      const stat = await fs.stat(sidecarPath);
      if (stat.isFile() && stat.size > 0) {
        sidecars.push({ path: sidecarPath, size: stat.size });
      }
    } catch {
      // Ignore missing or inaccessible sidecars.
    }
  }

  return {
    hasActiveSidecar: sidecars.length > 0,
    sidecars,
  };
}

export interface HexBytePatch {
  offset: number;
  byte: number;
}

/**
 * In-place offset patching for Hex Edit Mode so multi-GB files can be patched
 * without loading the entire file into RAM.
 */
export async function applyHexPatchesInPlace(
  localFsPath: string,
  patches: HexBytePatch[],
  createBackup = false,
  backupAlreadyCreated = false,
  callbacks: Pick<AtomicWriteOptions, 'onTempCreated' | 'onTempFinished'> = {},
): Promise<{ backupPath?: string; patchedCount: number; savedStat?: AtomicFileStat }> {
  let backupPath: string | undefined;
  if (createBackup && !backupAlreadyCreated) {
    const stat = await defaultFsOps.stat(localFsPath);
    if (stat.size <= MAX_AUTO_BACKUP_BYTES) {
      backupPath = await writeBackupAtomically(localFsPath, defaultFsOps, callbacks);
    }
  }

  const handle = await fs.open(localFsPath, 'r+');
  let patchedCount = 0;
  try {
    const single = Buffer.alloc(1);
    for (const p of patches) {
      if (!Number.isFinite(p.offset) || p.offset < 0) continue;
      single[0] = p.byte & 0xff;
      await handle.write(single, 0, 1, Math.floor(p.offset));
      patchedCount++;
    }
    await handle.sync();
  } finally {
    await handle.close();
  }

  let savedStat: AtomicFileStat | undefined;
  try {
    savedStat = await defaultFsOps.stat(localFsPath);
  } catch {
    savedStat = undefined;
  }

  return { backupPath, patchedCount, savedStat };
}
