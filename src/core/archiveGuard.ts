// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { Inflate, unzipSync } from 'fflate';

export interface ArchiveGuardLimits {
  maxRatio: number;
  maxSingleEntryBytes: number;
  maxTotalUncompressedBytes: number;
  maxEntries: number;
  maxNestingDepth: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveGuardLimits = {
  maxRatio: 100,
  maxSingleEntryBytes: 200 * 1024 * 1024,
  maxTotalUncompressedBytes: 1024 * 1024 * 1024,
  maxEntries: 50_000,
  maxNestingDepth: 2,
};

export interface ZipCentralDirEntry {
  path: string;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  localHeaderOffset: number;
  isDirectory: boolean;
  isSymlink: boolean;
}

export class ArchiveBombError extends Error {
  constructor(
    public readonly code:
      | 'RATIO_EXCEEDED'
      | 'ENTRY_SIZE_EXCEEDED'
      | 'TOTAL_SIZE_EXCEEDED'
      | 'ENTRY_COUNT_EXCEEDED'
      | 'NESTING_DEPTH_EXCEEDED'
      | 'PATH_TRAVERSAL'
      | 'SYMLINK_BLOCKED'
      | 'STREAM_SIZE_MISMATCH'
      | 'INVALID_ARCHIVE',
    message: string,
  ) {
    super(message);
    this.name = 'ArchiveBombError';
  }
}

export function isUnsafeArchivePath(entryPath: string): boolean {
  if (!entryPath || entryPath.includes('\0')) return true;
  const normalized = entryPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    return true;
  }
  const segments = normalized.split('/');
  return segments.some((s) => s === '..');
}

/**
 * Parses ZIP Central Directory headers without decompressing any payload.
 * Used as Layer 1 bomb check before any inflation begins.
 */
export function inspectZipCentralDirectory(bytes: Uint8Array): ZipCentralDirEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdSize = 22;
  if (bytes.byteLength < minEocdSize) {
    throw new ArchiveBombError('INVALID_ARCHIVE', 'File is too small to be a valid ZIP archive.');
  }

  // Locate End of Central Directory (0x06054b50) scanning backwards up to 64KB + 22
  const searchStart = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - minEocdSize; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new ArchiveBombError('INVALID_ARCHIVE', 'ZIP End of Central Directory signature not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdOffset + cdSize > bytes.byteLength) {
    throw new ArchiveBombError('INVALID_ARCHIVE', 'ZIP Central Directory bounds exceed file length.');
  }

  const entries: ZipCentralDirEntry[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (pos + 46 <= cdEnd && entries.length < totalEntries + 1) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x02014b50) {
      break;
    }
    const compressionMethod = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const externalAttr = view.getUint32(pos + 38, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.byteLength) {
      throw new ArchiveBombError('INVALID_ARCHIVE', 'ZIP entry filename exceeds archive bounds.');
    }

    const path = decoder.decode(bytes.subarray(nameStart, nameEnd));
    const unixMode = (externalAttr >>> 16) & 0xffff;
    const isSymlink = (unixMode & 0o170000) === 0o120000;
    const isDirectory = path.endsWith('/') || (unixMode & 0o170000) === 0o040000;

    entries.push({
      path,
      compressedSize,
      uncompressedSize,
      compressionMethod,
      localHeaderOffset,
      isDirectory,
      isSymlink,
    });

    pos = nameEnd + extraLen + commentLen;
  }

  return entries;
}

export function validateZipHeaders(
  entries: ZipCentralDirEntry[],
  limits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
  nestingDepth = 0,
): void {
  if (nestingDepth > limits.maxNestingDepth) {
    throw new ArchiveBombError(
      'NESTING_DEPTH_EXCEEDED',
      `Archive nesting depth (${nestingDepth}) exceeds limit (${limits.maxNestingDepth}).`,
    );
  }
  if (entries.length > limits.maxEntries) {
    throw new ArchiveBombError(
      'ENTRY_COUNT_EXCEEDED',
      `Archive contains ${entries.length} entries, exceeding maximum (${limits.maxEntries}).`,
    );
  }

  let totalUncompressed = 0;
  for (const entry of entries) {
    if (isUnsafeArchivePath(entry.path)) {
      throw new ArchiveBombError('PATH_TRAVERSAL', `Blocked unsafe archive entry path: ${entry.path}`);
    }
    if (entry.isSymlink) {
      throw new ArchiveBombError('SYMLINK_BLOCKED', `Blocked symbolic link entry inside archive: ${entry.path}`);
    }
    if (entry.uncompressedSize > limits.maxSingleEntryBytes) {
      throw new ArchiveBombError(
        'ENTRY_SIZE_EXCEEDED',
        `Entry "${entry.path}" uncompressed size (${entry.uncompressedSize} B) exceeds limit (${limits.maxSingleEntryBytes} B).`,
      );
    }

    if (entry.uncompressedSize > 0) {
      const denom = Math.max(1, entry.compressedSize);
      const ratio = entry.uncompressedSize / denom;
      if (ratio > limits.maxRatio && entry.uncompressedSize > 64 * 1024) {
        throw new ArchiveBombError(
          'RATIO_EXCEEDED',
          `Blocked potential zip bomb: "${entry.path}" compression ratio ${ratio.toFixed(1)}:1 exceeds ${limits.maxRatio}:1.`,
        );
      }
    }

    totalUncompressed += entry.uncompressedSize;
    if (totalUncompressed > limits.maxTotalUncompressedBytes) {
      throw new ArchiveBombError(
        'TOTAL_SIZE_EXCEEDED',
        `Total uncompressed archive size (${totalUncompressed} B) exceeds limit (${limits.maxTotalUncompressedBytes} B).`,
      );
    }
  }
}

/**
 * Layer 2: Streaming raw-deflate inflation with real output byte counting.
 * Stops immediately if a forged Central Directory header lied about uncompressedSize.
 */
export function safeInflateRawWithCounter(
  compressedData: Uint8Array,
  maxBytes: number,
  maxRatio: number,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  let totalOut = 0;
  let abortedError: ArchiveBombError | null = null;
  const effectiveMaxByRatio = Math.max(
    64 * 1024,
    Math.min(maxBytes, Math.max(1, compressedData.byteLength) * maxRatio),
  );
  const hardCap = Math.min(maxBytes, effectiveMaxByRatio);

  const inflater = new Inflate((chunk) => {
    if (abortedError) return;
    totalOut += chunk.byteLength;
    if (totalOut > hardCap) {
      abortedError = new ArchiveBombError(
        'STREAM_SIZE_MISMATCH',
        `Streaming decompression aborted: real output exceeded safe cap (${hardCap} B). Possible forged-header zip bomb.`,
      );
      return;
    }
    chunks.push(chunk);
  });

  // Push in 16 KB slices so abort happens promptly without expanding the entire payload in one shot
  const step = 16 * 1024;
  for (let offset = 0; offset < compressedData.byteLength; offset += step) {
    const isFinal = offset + step >= compressedData.byteLength;
    const slice = compressedData.subarray(offset, Math.min(compressedData.byteLength, offset + step));
    inflater.push(slice, isFinal);
    if (abortedError) {
      throw abortedError;
    }
  }

  const out = new Uint8Array(totalOut);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

/**
 * Safely unzips selected entries (or all entries) enforcing both Layer 1 header validation
 * and Layer 2 real streaming decompression counters.
 */
export function safeUnzipEntries(
  zipBytes: Uint8Array,
  limits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
  filter?: (path: string) => boolean,
  nestingDepth = 0,
): { entries: ZipCentralDirEntry[]; files: Record<string, Uint8Array> } {
  const entries = inspectZipCentralDirectory(zipBytes);
  validateZipHeaders(entries, limits, nestingDepth);

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const files: Record<string, Uint8Array> = {};
  let totalDecompressed = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (filter && !filter(entry.path)) continue;

    const lho = entry.localHeaderOffset;
    if (lho + 30 > zipBytes.byteLength || view.getUint32(lho, true) !== 0x04034b50) {
      throw new ArchiveBombError('INVALID_ARCHIVE', `Invalid local file header for "${entry.path}".`);
    }

    const localNameLen = view.getUint16(lho + 26, true);
    const localExtraLen = view.getUint16(lho + 28, true);
    const dataStart = lho + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > zipBytes.byteLength) {
      throw new ArchiveBombError('INVALID_ARCHIVE', `Compressed data bounds invalid for "${entry.path}".`);
    }

    const rawSlice = zipBytes.subarray(dataStart, dataEnd);
    let output: Uint8Array;
    const remainingBudget = Math.max(0, limits.maxTotalUncompressedBytes - totalDecompressed);
    const entryCap = Math.min(limits.maxSingleEntryBytes, remainingBudget);

    if (entry.compressionMethod === 0) {
      // Stored (uncompressed)
      if (rawSlice.byteLength > entryCap) {
        throw new ArchiveBombError('ENTRY_SIZE_EXCEEDED', `Stored entry "${entry.path}" exceeds safe limit.`);
      }
      output = rawSlice.slice();
    } else if (entry.compressionMethod === 8) {
      // Deflate — use streaming counter
      output = safeInflateRawWithCounter(rawSlice, entryCap, limits.maxRatio);
    } else {
      // Fallback for rare ZIP methods only if header already passed strict validation
      const single = unzipSync(zipBytes, {
        filter: (f) => f.name === entry.path,
      });
      const extracted = single[entry.path];
      if (!extracted) continue;
      if (extracted.byteLength > entryCap) {
        throw new ArchiveBombError('STREAM_SIZE_MISMATCH', `Entry "${entry.path}" exceeded safe decompressed size.`);
      }
      output = extracted;
    }

    totalDecompressed += output.byteLength;
    if (totalDecompressed > limits.maxTotalUncompressedBytes) {
      throw new ArchiveBombError('TOTAL_SIZE_EXCEEDED', 'Total decompressed bytes exceeded archive budget.');
    }

    files[entry.path] = output;
  }

  return { entries, files };
}
