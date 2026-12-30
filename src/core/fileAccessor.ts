// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { promises as fs, watch as fsWatch, type FSWatcher } from 'node:fs';
import { basename } from 'node:path';

export interface FileStatInfo {
  size: number;
  mtimeMs: number;
  isLocalFs: boolean;
}

export interface FileStatSnapshot {
  size: number;
  mtimeMs: number;
}

/**
 * Guards against spurious Windows `fs.watch()` events (antivirus scans, Explorer/indexer touches)
 * and echoes from DuckView's own saves. Only reports a change when size or mtime genuinely shifted.
 */
export function shouldReportExternalFileChange(
  current: FileStatSnapshot | null | undefined,
  lastKnown: FileStatSnapshot | undefined,
  lastSaved: FileStatSnapshot | undefined,
  lastSavedAtMs: number,
  nowMs = Date.now(),
  mtimeToleranceMs = 50,
): boolean {
  if (!current || !lastKnown) return false;
  if (
    current.size === lastKnown.size &&
    Math.abs(current.mtimeMs - lastKnown.mtimeMs) < mtimeToleranceMs
  ) {
    return false;
  }
  if (
    lastSaved &&
    current.size === lastSaved.size &&
    Math.abs(current.mtimeMs - lastSaved.mtimeMs) < mtimeToleranceMs
  ) {
    return false;
  }
  if (nowMs - lastSavedAtMs < 1000 && lastSaved?.size === current.size) {
    return false;
  }
  return true;
}

export interface FileDisposable {
  dispose(): void;
}

export interface FileAccessor {
  readonly uriString: string;
  readonly fileName: string;
  readonly localFsPath?: string;
  readonly supportsRangeRead: boolean;
  stat(): Promise<FileStatInfo>;
  readChunk(offset: number, length: number): Promise<Uint8Array>;
  readAll(maxBytes: number): Promise<Uint8Array>;
  watch(onChange: () => void): FileDisposable;
  close(): Promise<void>;
}

export class FileTooLargeError extends Error {
  constructor(size: number, maxBytes: number) {
    super(`File size (${size} bytes) exceeds maximum allowed full-read limit (${maxBytes} bytes).`);
    this.name = 'FileTooLargeError';
  }
}

export class NodeFsAccessor implements FileAccessor {
  readonly uriString: string;
  readonly fileName: string;
  readonly localFsPath: string;
  readonly supportsRangeRead = true;
  private handle: fs.FileHandle | null = null;
  private opening: Promise<fs.FileHandle> | null = null;
  private closed = false;

  constructor(fsPath: string, uriString?: string) {
    this.localFsPath = fsPath;
    this.uriString = uriString ?? `file://${fsPath}`;
    this.fileName = basename(fsPath);
  }

  async stat(): Promise<FileStatInfo> {
    const s = await fs.stat(this.localFsPath);
    return {
      size: s.size,
      mtimeMs: s.mtimeMs,
      isLocalFs: true,
    };
  }

  private async ensureHandle(): Promise<fs.FileHandle> {
    if (this.closed) {
      throw new Error('NodeFsAccessor has been closed.');
    }
    if (this.handle) return this.handle;
    if (!this.opening) {
      this.opening = fs.open(this.localFsPath, 'r').then((h) => {
        this.handle = h;
        return h;
      });
    }
    return this.opening;
  }

  async readChunk(offset: number, length: number): Promise<Uint8Array> {
    const safeOffset = Math.max(0, Math.floor(offset));
    const safeLength = Math.max(0, Math.floor(length));
    if (safeLength === 0) return new Uint8Array(0);

    const handle = await this.ensureHandle();
    const buf = Buffer.allocUnsafe(safeLength);
    const { bytesRead } = await handle.read(buf, 0, safeLength, safeOffset);
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  }

  async readAll(maxBytes: number): Promise<Uint8Array> {
    const info = await this.stat();
    if (info.size > maxBytes) {
      throw new FileTooLargeError(info.size, maxBytes);
    }
    const buf = await fs.readFile(this.localFsPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  watch(onChange: () => void): FileDisposable {
    let watcher: FSWatcher | null = null;
    let timer: NodeJS.Timeout | null = null;
    try {
      watcher = fsWatch(this.localFsPath, { persistent: false }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          onChange();
        }, 300);
      });
    } catch {
      // Ignore if OS watch limit reached or unsupported
    }
    return {
      dispose: () => {
        if (timer) clearTimeout(timer);
        watcher?.close();
        watcher = null;
      },
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    const h = this.handle;
    this.handle = null;
    this.opening = null;
    if (h) {
      await h.close().catch(() => {});
    }
  }
}

export interface VscodeLikeUri {
  scheme: string;
  fsPath: string;
  path: string;
  toString(): string;
}

export interface VscodeLikeFs {
  stat(uri: VscodeLikeUri): Thenable<{ size: number; mtime: number }>;
  readFile(uri: VscodeLikeUri): Thenable<Uint8Array>;
}

export interface VscodeWatcherFactory {
  (uri: VscodeLikeUri, onChange: () => void): FileDisposable;
}

export class VscodeFsAccessor implements FileAccessor {
  readonly uriString: string;
  readonly fileName: string;
  readonly localFsPath?: string;
  readonly supportsRangeRead = false;
  private cachedBytes: Uint8Array | null = null;
  private readonly maxVirtualReadBytes: number;

  constructor(
    private readonly uri: VscodeLikeUri,
    private readonly vfs: VscodeLikeFs,
    private readonly watcherFactory?: VscodeWatcherFactory,
    maxVirtualReadBytes = 100 * 1024 * 1024,
  ) {
    this.uriString = uri.toString();
    const parts = uri.path.split('/');
    this.fileName = parts[parts.length - 1] || 'untitled';
    this.localFsPath = uri.scheme === 'file' ? uri.fsPath : undefined;
    this.maxVirtualReadBytes = maxVirtualReadBytes;
  }

  async stat(): Promise<FileStatInfo> {
    const s = await this.vfs.stat(this.uri);
    return {
      size: s.size,
      mtimeMs: s.mtime,
      isLocalFs: false,
    };
  }

  async readChunk(offset: number, length: number): Promise<Uint8Array> {
    if (!this.cachedBytes) {
      this.cachedBytes = await this.readAll(this.maxVirtualReadBytes);
    }
    const start = Math.max(0, Math.min(this.cachedBytes.length, Math.floor(offset)));
    const end = Math.max(start, Math.min(this.cachedBytes.length, start + Math.floor(length)));
    return this.cachedBytes.subarray(start, end);
  }

  async readAll(maxBytes: number): Promise<Uint8Array> {
    const info = await this.stat();
    if (info.size > maxBytes) {
      throw new FileTooLargeError(info.size, maxBytes);
    }
    const bytes = await this.vfs.readFile(this.uri);
    if (bytes.byteLength > maxBytes) {
      throw new FileTooLargeError(bytes.byteLength, maxBytes);
    }
    return bytes;
  }

  watch(onChange: () => void): FileDisposable {
    if (this.watcherFactory) {
      return this.watcherFactory(this.uri, onChange);
    }
    return { dispose: () => {} };
  }

  async close(): Promise<void> {
    this.cachedBytes = null;
  }
}

export function createFileAccessor(
  uri: VscodeLikeUri,
  vfs?: VscodeLikeFs,
  watcherFactory?: VscodeWatcherFactory,
): FileAccessor {
  if (uri.scheme === 'file' && uri.fsPath) {
    return new NodeFsAccessor(uri.fsPath, uri.toString());
  }
  if (!vfs) {
    throw new Error(`Cannot open non-local URI scheme "${uri.scheme}" without vscode.workspace.fs.`);
  }
  return new VscodeFsAccessor(uri, vfs, watcherFactory);
}
