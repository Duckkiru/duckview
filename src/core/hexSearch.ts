// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

export interface HexByteReadable {
  readRange(offset: number, length: number): Promise<Uint8Array>;
}

export interface HexSearchOptions {
  startOffset?: number;
  maxMatches?: number;
  chunkBytes?: number;
  caseInsensitiveAscii?: boolean;
  signal?: AbortSignal;
}

export interface HexSearchResult {
  matches: number[];
  scannedBytes: number;
  patternLength: number;
  capped: boolean;
}

const DEFAULT_STREAM_CHUNK = 512 * 1024; // 512 KB streaming window

/**
 * Parses a hex byte pattern string like `"50 4B 03 04"` or `"504b0304"` into raw bytes.
 */
export function parseHexPattern(input: string): Uint8Array {
  const clean = input.replace(/[\s,:-]+/g, '').replace(/^0x/i, '');
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('Chuỗi Hex không hợp lệ (ví dụ hợp lệ: "50 4B 03 04" hoặc "FFD8FF").');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toLowerAscii(b: number): number {
  return b >= 0x41 && b <= 0x5a ? b + 32 : b;
}

/**
 * Builds the Boyer-Moore-Horspool bad-character shift table (256 entries, O(m)).
 */
function buildBmhShiftTable(pattern: Uint8Array, caseInsensitiveAscii: boolean): Int32Array {
  const m = pattern.byteLength;
  const table = new Int32Array(256).fill(m);
  for (let i = 0; i < m - 1; i++) {
    const b = pattern[i];
    const shift = m - 1 - i;
    if (caseInsensitiveAscii && ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a))) {
      const low = toLowerAscii(b);
      table[low] = shift;
      table[low - 32] = shift;
    } else {
      table[b] = shift;
    }
  }
  return table;
}

/**
 * Runs Boyer-Moore-Horspool search inside an in-memory buffer.
 * Sub-linear O(n/m) average time on typical binary/text data.
 */
export function searchBufferBmh(
  haystack: Uint8Array,
  pattern: Uint8Array,
  caseInsensitiveAscii = false,
  maxMatches = 64,
): number[] {
  const n = haystack.byteLength;
  const m = pattern.byteLength;
  if (m === 0 || n < m) return [];

  const shift = buildBmhShiftTable(pattern, caseInsensitiveAscii);
  const last = m - 1;
  const matches: number[] = [];

  if (!caseInsensitiveAscii) {
    const lastByte = pattern[last];
    let i = 0;
    while (i <= n - m) {
      const curLast = haystack[i + last];
      if (curLast === lastByte) {
        let j = last - 1;
        while (j >= 0 && haystack[i + j] === pattern[j]) j--;
        if (j < 0) {
          matches.push(i);
          if (matches.length >= maxMatches) break;
          i += m;
          continue;
        }
      }
      i += shift[curLast];
    }
    return matches;
  }

  const foldedPat = new Uint8Array(m);
  for (let k = 0; k < m; k++) foldedPat[k] = toLowerAscii(pattern[k]);
  const lastFolded = foldedPat[last];

  let i = 0;
  while (i <= n - m) {
    const curLast = toLowerAscii(haystack[i + last]);
    if (curLast === lastFolded) {
      let j = last - 1;
      while (j >= 0 && toLowerAscii(haystack[i + j]) === foldedPat[j]) j--;
      if (j < 0) {
        matches.push(i);
        if (matches.length >= maxMatches) break;
        i += m;
        continue;
      }
    }
    i += shift[haystack[i + last]];
  }
  return matches;
}

/**
 * Streaming Boyer-Moore-Horspool search over arbitrary multi-GB files via `ChunkedReader`.
 * Overlaps chunk boundaries by `(pattern.length - 1)` bytes so split patterns are never missed
 * while keeping peak RAM bounded to ~1 chunk (~512 KB).
 */
export async function searchHexStream(
  reader: HexByteReadable,
  fileSize: number,
  pattern: Uint8Array,
  options: HexSearchOptions = {},
): Promise<HexSearchResult> {
  const m = pattern.byteLength;
  const startOffset = Math.max(0, Math.floor(options.startOffset ?? 0));
  const maxMatches = Math.max(1, Math.min(200, options.maxMatches ?? 50));
  const chunkBytes = Math.max(m * 4, options.chunkBytes ?? DEFAULT_STREAM_CHUNK);
  const caseInsensitive = Boolean(options.caseInsensitiveAscii);

  if (m === 0 || startOffset + m > fileSize) {
    return { matches: [], scannedBytes: 0, patternLength: m, capped: false };
  }

  const matches: number[] = [];
  const seen = new Set<number>();
  const overlap = Math.max(0, m - 1);
  let cursor = startOffset;
  let scannedBytes = 0;
  let capped = false;

  while (cursor + m <= fileSize) {
    if (options.signal?.aborted) break;
    const readLen = Math.min(chunkBytes + overlap, fileSize - cursor);
    const buf = await reader.readRange(cursor, readLen);
    if (buf.byteLength < m) break;

    const localHits = searchBufferBmh(buf, pattern, caseInsensitive, maxMatches - matches.length);
    for (const localOff of localHits) {
      const absOff = cursor + localOff;
      if (!seen.has(absOff)) {
        seen.add(absOff);
        matches.push(absOff);
        if (matches.length >= maxMatches) {
          capped = true;
          break;
        }
      }
    }

    const advance = Math.min(chunkBytes, buf.byteLength);
    scannedBytes += advance;
    if (capped || cursor + readLen >= fileSize) break;
    cursor += chunkBytes;
  }

  return {
    matches,
    scannedBytes,
    patternLength: m,
    capped,
  };
}
