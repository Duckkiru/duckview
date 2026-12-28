// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { constants as fsConstants, promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyHexPatchesInPlace,
  atomicWriteBytes,
  checkSqliteWalSidecars,
  sweepOrphanTmpFiles,
  type AtomicFsOps,
} from '../../src/core/atomicWriter';
import type { VscodeLikeUri } from '../../src/core/fileAccessor';

function toFileUri(fsPath: string): VscodeLikeUri {
  return {
    scheme: 'file',
    fsPath,
    path: fsPath,
    toString: () => `file://${fsPath}`,
  };
}

function makeErrnoError(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

describe('atomicWriter v2 crash hardening', () => {
  let workDir: string;

  beforeEach(async () => {
    workDir = await fs.mkdtemp(join(tmpdir(), `ufv-atomic-crash-${randomUUID()}-`));
  });

  afterEach(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  it('preserves original file and cleans up temp file when crash occurs mid-temp-write', async () => {
    const target = join(workDir, 'doc.xlsx');
    const original = Buffer.from('ORIGINAL-SAFE-CONTENT');
    await fs.writeFile(target, original);

    const created: string[] = [];
    const finished: string[] = [];
    let renameCalled = false;

    const fsOps: Partial<AtomicFsOps> = {
      async open(path, flags, mode) {
        const handle = await fs.open(path, flags, mode);
        return {
          async writeFile(data) {
            await handle.writeFile(data.subarray(0, 4));
            throw makeErrnoError('EIO', 'Simulated crash mid-temp-write');
          },
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      },
      async rename(oldPath, newPath) {
        renameCalled = true;
        await fs.rename(oldPath, newPath);
      },
    };

    await expect(
      atomicWriteBytes(toFileUri(target), new Uint8Array(Buffer.from('NEW-CORRUPTED-CONTENT')), {
        fsOps,
        onTempCreated: (p) => created.push(p),
        onTempFinished: (p) => finished.push(p),
      }),
    ).rejects.toThrow('Simulated crash mid-temp-write');

    expect(renameCalled).toBe(false);
    expect(Buffer.from(await fs.readFile(target)).equals(original)).toBe(true);
    expect(created).toHaveLength(1);
    expect(basename(created[0]).startsWith('.ufv-tmp-')).toBe(true);
    expect(finished).toEqual(created);
    await expect(fs.readdir(workDir)).resolves.toEqual(['doc.xlsx']);
  });

  it('preserves existing good .bak and original file when crash occurs mid-.bak-temp-write', async () => {
    const target = join(workDir, 'data.sqlite');
    const backup = `${target}.bak`;
    const original = Buffer.from('CURRENT-GOOD-DB');
    const goodBackup = Buffer.from('PREVIOUS-GOOD-BACKUP');
    await fs.writeFile(target, original);
    await fs.writeFile(backup, goodBackup);

    const created: string[] = [];
    const finished: string[] = [];
    let renameCalled = false;

    const fsOps: Partial<AtomicFsOps> = {
      async copyFile(_src, dest) {
        await fs.writeFile(dest, Buffer.from('PARTIAL-BROKEN-BACKUP'));
        throw makeErrnoError('ENOSPC', 'Simulated disk full mid-backup-write');
      },
      async rename(oldPath, newPath) {
        renameCalled = true;
        await fs.rename(oldPath, newPath);
      },
    };

    await expect(
      atomicWriteBytes(toFileUri(target), new Uint8Array(Buffer.from('NEW-DB-BYTES')), {
        createBackup: true,
        backupAlreadyCreated: false,
        fsOps,
        onTempCreated: (p) => created.push(p),
        onTempFinished: (p) => finished.push(p),
      }),
    ).rejects.toThrow('Simulated disk full mid-backup-write');

    expect(renameCalled).toBe(false);
    expect(Buffer.from(await fs.readFile(target)).equals(original)).toBe(true);
    expect(Buffer.from(await fs.readFile(backup)).equals(goodBackup)).toBe(true);
    expect(created).toHaveLength(1);
    expect(basename(created[0]).startsWith('.ufv-bak-tmp-')).toBe(true);
    expect(finished).toEqual(created);
    expect((await fs.readdir(workDir)).sort()).toEqual(['data.sqlite', 'data.sqlite.bak']);
  });

  it('preserves existing good .bak and original file when .bak fsync fails before backup rename', async () => {
    const target = join(workDir, 'sheet.xlsx');
    const backup = `${target}.bak`;
    const original = Buffer.from('ORIGINAL-SHEET');
    const goodBackup = Buffer.from('GOOD-OLD-BACKUP');
    await fs.writeFile(target, original);
    await fs.writeFile(backup, goodBackup);

    const created: string[] = [];
    const finished: string[] = [];

    const fsOps: Partial<AtomicFsOps> = {
      copyFile: (src, dest) => fs.copyFile(src, dest, fsConstants.COPYFILE_EXCL),
      async open(path, flags, mode) {
        const handle = await fs.open(path, flags, mode);
        return {
          writeFile: (data) => handle.writeFile(data),
          async sync() {
            if (basename(path).startsWith('.ufv-bak-tmp-')) {
              throw makeErrnoError('EIO', 'Simulated fsync error on backup temp');
            }
            await handle.sync();
          },
          close: () => handle.close(),
        };
      },
    };

    await expect(
      atomicWriteBytes(toFileUri(target), new Uint8Array(Buffer.from('NEXT-SHEET')), {
        createBackup: true,
        backupAlreadyCreated: false,
        fsOps,
        onTempCreated: (p) => created.push(p),
        onTempFinished: (p) => finished.push(p),
      }),
    ).rejects.toThrow('Simulated fsync error on backup temp');

    expect(Buffer.from(await fs.readFile(target)).equals(original)).toBe(true);
    expect(Buffer.from(await fs.readFile(backup)).equals(goodBackup)).toBe(true);
    expect(created).toHaveLength(1);
    expect(finished).toEqual(created);
    expect((await fs.readdir(workDir)).sort()).toEqual(['sheet.xlsx', 'sheet.xlsx.bak']);
  });

  it('retries transient EBUSY once and succeeds cleanly on attempt 2 with savedStat', async () => {
    const target = join(workDir, 'report.docx');
    const original = Buffer.from('OLD');
    const nextBytes = new Uint8Array(Buffer.from('UPDATED-REPORT-CONTENT'));
    await fs.writeFile(target, original);

    const created: string[] = [];
    const finished: string[] = [];
    let renameAttempts = 0;

    const fsOps: Partial<AtomicFsOps> = {
      async rename(oldPath, newPath) {
        renameAttempts++;
        if (renameAttempts === 1) {
          throw makeErrnoError('EBUSY', 'Windows transient antivirus lock');
        }
        await fs.rename(oldPath, newPath);
      },
    };

    const res = await atomicWriteBytes(toFileUri(target), nextBytes, {
      createBackup: false,
      fsOps,
      onTempCreated: (p) => created.push(p),
      onTempFinished: (p) => finished.push(p),
    });

    const diskStat = await fs.stat(target);
    expect(renameAttempts).toBe(2);
    expect(Buffer.from(await fs.readFile(target)).equals(Buffer.from(nextBytes))).toBe(true);
    expect(res.backupPath).toBeUndefined();
    expect(res.savedStat).toEqual({ size: diskStat.size, mtimeMs: diskStat.mtimeMs });
    expect(created).toHaveLength(1);
    expect(finished).toEqual(created);
    expect(await fs.readdir(workDir)).toEqual(['report.docx']);
  });

  it('retries transient EPERM once and succeeds cleanly on attempt 2', async () => {
    const target = join(workDir, 'slides.pptx');
    const nextBytes = new Uint8Array(Buffer.from('PPTX-DATA'));
    let renameAttempts = 0;

    const res = await atomicWriteBytes(toFileUri(target), nextBytes, {
      createBackup: true,
      fsOps: {
        async rename(oldPath, newPath) {
          renameAttempts++;
          if (renameAttempts === 1) {
            throw makeErrnoError('EPERM', 'Windows transient permission lock');
          }
          await fs.rename(oldPath, newPath);
        },
      },
    });

    expect(renameAttempts).toBe(2);
    expect(res.backupPath).toBeUndefined();
    expect(res.savedStat?.size).toBe(nextBytes.byteLength);
    expect(Buffer.from(await fs.readFile(target)).equals(Buffer.from(nextBytes))).toBe(true);
  });

  it('fails after 3 EBUSY rename attempts and cleans up temp file', async () => {
    const target = join(workDir, 'locked.pdf');
    const original = Buffer.from('KEEP-ME');
    await fs.writeFile(target, original);
    let renameAttempts = 0;

    await expect(
      atomicWriteBytes(toFileUri(target), new Uint8Array(Buffer.from('NEW-PDF')), {
        fsOps: {
          async rename() {
            renameAttempts++;
            throw makeErrnoError('EBUSY', 'Persistent lock');
          },
        },
      }),
    ).rejects.toThrow('Persistent lock');

    expect(renameAttempts).toBe(3);
    expect(Buffer.from(await fs.readFile(target)).equals(original)).toBe(true);
    expect(await fs.readdir(workDir)).toEqual(['locked.pdf']);
  });

  it('keeps orphan temp path tracked when cleanup rm fails', async () => {
    const target = join(workDir, 'orphan.bin');
    const created: string[] = [];
    const finished: string[] = [];

    await expect(
      atomicWriteBytes(toFileUri(target), new Uint8Array([1, 2, 3]), {
        fsOps: {
          async rename() {
            throw makeErrnoError('EIO', 'Fatal rename error');
          },
          async rm() {
            throw makeErrnoError('EBUSY', 'Temp still locked');
          },
        },
        onTempCreated: (p) => created.push(p),
        onTempFinished: (p) => finished.push(p),
      }),
    ).rejects.toThrow('Fatal rename error');

    expect(created).toHaveLength(1);
    expect(finished).toEqual([]);
    const cleaned = await sweepOrphanTmpFiles(created);
    expect(cleaned).toEqual(created);
  });

  it('delegates non-local URI writes to vfs', async () => {
    const seen: Uint8Array[] = [];
    const res = await atomicWriteBytes(
      { scheme: 'vscode-remote', fsPath: '', path: '/remote/a.bin', toString: () => 'vscode-remote:///remote/a.bin' },
      new Uint8Array([9, 8, 7]),
      {
        vfs: {
          writeFile: async (_uri, content) => {
            seen.push(content);
          },
        },
      },
    );
    expect(res).toEqual({});
    expect(seen).toHaveLength(1);
    expect(Array.from(seen[0])).toEqual([9, 8, 7]);
  });

  it('sweepOrphanTmpFiles deletes only .ufv-tmp-* and .ufv-bak-tmp-* regular files', async () => {
    const tmpMain = join(workDir, '.ufv-tmp-11111111-1111-1111-1111-111111111111');
    const tmpBak = join(workDir, '.ufv-bak-tmp-22222222-2222-2222-2222-222222222222');
    const missingTmp = join(workDir, '.ufv-tmp-33333333-3333-3333-3333-333333333333');
    const barePrefix = join(workDir, '.ufv-tmp-');
    const normalFile = join(workDir, 'important.txt');
    const normalBak = join(workDir, 'important.txt.bak');
    const tmpDir = join(workDir, '.ufv-tmp-subdir');

    await fs.writeFile(tmpMain, 'temp1');
    await fs.writeFile(tmpBak, 'temp2');
    await fs.writeFile(barePrefix, 'keep-bare');
    await fs.writeFile(normalFile, 'keep-me');
    await fs.writeFile(normalBak, 'keep-bak');
    await fs.mkdir(tmpDir);

    const cleaned = await sweepOrphanTmpFiles([
      tmpMain,
      tmpMain,
      tmpBak,
      missingTmp,
      barePrefix,
      normalFile,
      normalBak,
      tmpDir,
      '',
    ]);

    expect(cleaned).toEqual([tmpMain, tmpBak]);
    const remaining = (await fs.readdir(workDir)).sort();
    expect(remaining).toEqual(['.ufv-tmp-', '.ufv-tmp-subdir', 'important.txt', 'important.txt.bak']);
  });

  it('checkSqliteWalSidecars detects non-empty -wal/-journal/-shm and ignores empty/missing ones', async () => {
    const dbPath = join(workDir, 'app.db');
    await fs.writeFile(dbPath, Buffer.from('SQLite format 3\0'));

    expect(await checkSqliteWalSidecars(dbPath)).toEqual({
      hasActiveSidecar: false,
      sidecars: [],
    });

    await fs.writeFile(`${dbPath}-wal`, Buffer.alloc(0));
    await fs.writeFile(`${dbPath}-journal`, Buffer.alloc(0));
    await fs.writeFile(`${dbPath}-shm`, Buffer.alloc(0));
    expect(await checkSqliteWalSidecars(dbPath)).toEqual({
      hasActiveSidecar: false,
      sidecars: [],
    });

    await fs.writeFile(`${dbPath}-wal`, Buffer.alloc(4096, 1));
    await fs.writeFile(`${dbPath}-journal`, Buffer.alloc(512, 2));
    const result = await checkSqliteWalSidecars(dbPath);
    expect(result.hasActiveSidecar).toBe(true);
    expect(result.sidecars).toEqual([
      { path: `${dbPath}-wal`, size: 4096 },
      { path: `${dbPath}-journal`, size: 512 },
    ]);

    await fs.rm(`${dbPath}-wal`);
    await fs.rm(`${dbPath}-journal`);
    await fs.writeFile(`${dbPath}-shm`, Buffer.alloc(32768, 3));
    expect(await checkSqliteWalSidecars(dbPath)).toEqual({
      hasActiveSidecar: true,
      sidecars: [{ path: `${dbPath}-shm`, size: 32768 }],
    });
  });

  it('applyHexPatchesInPlace creates atomic .bak and returns savedStat', async () => {
    const target = join(workDir, 'sample.bin');
    await fs.writeFile(target, Buffer.from([0x01, 0x02, 0x03, 0x04]));

    const res = await applyHexPatchesInPlace(
      target,
      [
        { offset: 1, byte: 0xfe },
        { offset: -1, byte: 0x00 },
      ],
      true,
      false,
    );

    const diskStat = await fs.stat(target);
    expect(res.backupPath).toBe(`${target}.bak`);
    expect(res.patchedCount).toBe(1);
    expect(res.savedStat).toEqual({ size: diskStat.size, mtimeMs: diskStat.mtimeMs });
    expect(Array.from(await fs.readFile(target))).toEqual([0x01, 0xfe, 0x03, 0x04]);
    expect(Array.from(await fs.readFile(`${target}.bak`))).toEqual([0x01, 0x02, 0x03, 0x04]);
  });
});
