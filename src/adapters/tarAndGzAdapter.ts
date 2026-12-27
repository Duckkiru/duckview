// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { gunzipSync } from 'node:zlib';
import { DEFAULT_ARCHIVE_LIMITS, isUnsafeArchivePath, type ArchiveGuardLimits } from '../core/archiveGuard';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { ArchiveEntryInfo, ArchivePayload } from '../core/protocol';

/**
 * Pure-Node TAR / TAR.GZ / TGZ / GZ listing & preview adapter with bomb caps and path traversal guards.
 */
function parseTarEntries(tarBytes: Uint8Array): { entries: ArchiveEntryInfo[]; files: Record<string, Uint8Array> } {
  const entries: ArchiveEntryInfo[] = [];
  const files: Record<string, Uint8Array> = {};
  let pos = 0;

  while (pos + 512 <= tarBytes.byteLength) {
    const header = tarBytes.subarray(pos, pos + 512);
    // Two consecutive zero blocks mark end of archive
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const readStr = (start: number, len: number) => {
      let end = start;
      while (end < start + len && header[end] !== 0) end++;
      return Buffer.from(header.subarray(start, end)).toString('utf8').trim();
    };

    const name = readStr(0, 100);
    const prefix = readStr(345, 155);
    const fullPath = prefix ? `${prefix}/${name}` : name;
    const sizeOctal = readStr(124, 12).replace(/[^0-7]/g, '');
    const size = sizeOctal ? parseInt(sizeOctal, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 48);
    const isDirectory = typeFlag === '5' || fullPath.endsWith('/');

    if (fullPath && !isUnsafeArchivePath(fullPath)) {
      entries.push({
        path: fullPath,
        compressedSize: size,
        uncompressedSize: size,
        isDirectory,
      });
      const dataStart = pos + 512;
      const dataEnd = Math.min(tarBytes.byteLength, dataStart + size);
      if (!isDirectory && size <= 5 * 1024 * 1024) {
        files[fullPath] = tarBytes.subarray(dataStart, dataEnd);
      }
    }

    const blocks = Math.ceil(size / 512);
    pos += 512 + blocks * 512;
    if (entries.length >= 20_000) break;
  }

  return { entries, files };
}

export function parseTarOrGzToPayload(
  bytes: Uint8Array,
  fileName: string,
  extension: string,
  sha256Short?: string,
  limits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
): ArchivePayload {
  const isGzip =
    extension === '.gz' ||
    extension === '.tgz' ||
    (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);

  let effectiveBytes = bytes;
  const warnings: string[] = [];

  if (isGzip) {
    const maxOut = Math.min(limits.maxTotalUncompressedBytes, 128 * 1024 * 1024);
    const decompressed = gunzipSync(bytes, { maxOutputLength: maxOut });
    if (decompressed.byteLength > Math.max(64 * 1024, bytes.byteLength * limits.maxRatio)) {
      throw new Error('Blocked potential gzip bomb (expansion ratio exceeded).');
    }
    effectiveBytes = new Uint8Array(decompressed.buffer, decompressed.byteOffset, decompressed.byteLength);
  }

  const lowerName = fileName.toLowerCase();
  const isTar =
    extension === '.tar' ||
    extension === '.tgz' ||
    lowerName.endsWith('.tar.gz') ||
    (effectiveBytes.byteLength >= 262 &&
      Buffer.from(effectiveBytes.subarray(257, 262)).toString('ascii') === 'ustar');

  if (isTar) {
    const { entries } = parseTarEntries(effectiveBytes);
    const totalUncompressed = entries.reduce((a, e) => a + e.uncompressedSize, 0);
    return {
      kind: 'archive',
      entries,
      totalCompressed: bytes.byteLength,
      totalUncompressed,
      warnings,
      markdownExport: buildSafeMarkdownExport({
        fileName,
        format: isGzip ? 'tar.gz' : 'tar',
        sha256Short,
        bodyMarkdown: entries
          .slice(0, 300)
          .map((e) => `- \`${escapeUntrustedMarkdownText(e.path)}\` (${e.uncompressedSize} B)`)
          .join('\n'),
      }),
    };
  }

  // Standalone .gz single-file stream
  const innerName = fileName.replace(/\.gz$/i, '') || 'decompressed.bin';
  return {
    kind: 'archive',
    entries: [
      {
        path: innerName,
        compressedSize: bytes.byteLength,
        uncompressedSize: effectiveBytes.byteLength,
        isDirectory: false,
      },
    ],
    totalCompressed: bytes.byteLength,
    totalUncompressed: effectiveBytes.byteLength,
    warnings: ['Standalone gzip stream decompressed safely in memory.'],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'gzip',
      sha256Short,
      bodyMarkdown: `- \`${escapeUntrustedMarkdownText(innerName)}\` (${effectiveBytes.byteLength} B uncompressed)`,
    }),
  };
}
