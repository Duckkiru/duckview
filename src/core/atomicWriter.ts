// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { VscodeLikeUri } from './fileAccessor';

export interface VscodeWritableFs {
  writeFile(uri: VscodeLikeUri, content: Uint8Array): Thenable<void>;
}

export interface AtomicWriteOptions {
  createBackup?: boolean;
  backupAlreadyCreated?: boolean;
  vfs?: VscodeWritableFs;
}

export interface AtomicWriteResult {
  backupPath?: string;
}

/**
 * Atomically writes bytes to disk:
 * - For local `file://`: optional `.bak` copy on first save, write temp file in same dir,
 *   fsync handle, then atomic `fs.rename` swap so original file is never corrupted mid-write.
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

  const targetPath = uri.fsPath;
  const dir = dirname(targetPath);
  let backupPath: string | undefined;

  if (options.createBackup && !options.backupAlreadyCreated) {
    backupPath = `${targetPath}.bak`;
    await fs.copyFile(targetPath, backupPath).catch(() => {
      // Ignore if target does not exist yet (e.g. Save As)
      backupPath = undefined;
    });
  }

  const tempPath = join(dir, `.ufv-tmp-${randomUUID()}`);
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tempPath, 'w', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;

    await fs.rename(tempPath, targetPath);
    return { backupPath };
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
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
): Promise<{ backupPath?: string; patchedCount: number }> {
  let backupPath: string | undefined;
  if (createBackup && !backupAlreadyCreated) {
    const stat = await fs.stat(localFsPath);
    // Avoid duplicating multi-GB files for .bak automatically
    if (stat.size <= 100 * 1024 * 1024) {
      backupPath = `${localFsPath}.bak`;
      await fs.copyFile(localFsPath, backupPath).catch(() => {
        backupPath = undefined;
      });
    }
  }

  const handle = await fs.open(localFsPath, 'r+');
  try {
    const single = Buffer.alloc(1);
    let patchedCount = 0;
    for (const p of patches) {
      if (!Number.isFinite(p.offset) || p.offset < 0) continue;
      single[0] = p.byte & 0xff;
      await handle.write(single, 0, 1, Math.floor(p.offset));
      patchedCount++;
    }
    await handle.sync();
    return { backupPath, patchedCount };
  } finally {
    await handle.close();
  }
}
