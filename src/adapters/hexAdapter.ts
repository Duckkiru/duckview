// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import type { ChunkedReader } from '../core/chunkedReader';
import type { HexChunkData, HexPayload } from '../core/protocol';

export function computeSampleEntropy(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.byteLength; i++) {
    counts[bytes[i]]++;
  }
  let entropy = 0;
  const n = bytes.byteLength;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / n;
    entropy -= p * Math.log2(p);
  }
  return Number(entropy.toFixed(3));
}

export function extractAsciiStringsSample(bytes: Uint8Array, minLen = 6, maxResults = 60): string[] {
  const results: string[] = [];
  let current = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      current += String.fromCharCode(b);
    } else {
      if (current.length >= minLen) {
        results.push(current.slice(0, 160));
        if (results.length >= maxResults) return results;
      }
      current = '';
    }
  }
  if (current.length >= minLen && results.length < maxResults) {
    results.push(current.slice(0, 160));
  }
  return results;
}

export async function readHexChunk(
  reader: ChunkedReader,
  offset: number,
  length: number,
  totalSize: number,
): Promise<HexChunkData> {
  const clampedLen = Math.min(Math.max(1, length), 128 * 1024);
  const bytes = await reader.readRange(offset, clampedLen);
  return {
    offset,
    totalSize,
    bytesBase64: Buffer.from(bytes).toString('base64'),
  };
}

export async function createHexPayload(reader: ChunkedReader, totalSize: number): Promise<HexPayload> {
  const initialLen = Math.min(totalSize, 16 * 1024);
  const sampleBytes = initialLen > 0 ? await reader.readRange(0, initialLen) : new Uint8Array(0);
  return {
    kind: 'hex',
    totalSize,
    initialChunk: {
      offset: 0,
      totalSize,
      bytesBase64: Buffer.from(sampleBytes).toString('base64'),
    },
    stringsSample: extractAsciiStringsSample(sampleBytes),
    entropy: computeSampleEntropy(sampleBytes),
    warnings: [],
  };
}
