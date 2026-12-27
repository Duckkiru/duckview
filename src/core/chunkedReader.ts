// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import type { FileAccessor, FileStatInfo } from './fileAccessor';
import type { MemoryBudgetManager, MemoryLease } from './memoryBudgetManager';

export interface ChunkedReaderOptions {
  chunkSize?: number;
  maxCachedChunks?: number;
  budgetManager?: MemoryBudgetManager;
}

interface CacheEntry {
  data: Uint8Array;
  lease: MemoryLease | null;
}

export class ChunkedReader {
  private readonly chunkSize: number;
  private readonly maxCachedChunks: number;
  private readonly budgetManager?: MemoryBudgetManager;
  private readonly cache = new Map<number, CacheEntry>();
  private closed = false;

  constructor(
    public readonly accessor: FileAccessor,
    options: ChunkedReaderOptions = {},
  ) {
    this.chunkSize = options.chunkSize ?? 64 * 1024;
    this.maxCachedChunks = options.maxCachedChunks ?? 16;
    this.budgetManager = options.budgetManager;
  }

  async stat(): Promise<FileStatInfo> {
    return this.accessor.stat();
  }

  async readRange(offset: number, length: number): Promise<Uint8Array> {
    if (this.closed) {
      throw new Error('ChunkedReader has been closed.');
    }
    const safeOffset = Math.max(0, Math.floor(offset));
    const safeLength = Math.max(0, Math.floor(length));
    if (safeLength === 0) return new Uint8Array(0);

    const firstChunkIdx = Math.floor(safeOffset / this.chunkSize);
    const lastChunkIdx = Math.floor((safeOffset + safeLength - 1) / this.chunkSize);

    if (firstChunkIdx === lastChunkIdx) {
      const chunk = await this.getChunk(firstChunkIdx);
      const localStart = safeOffset - firstChunkIdx * this.chunkSize;
      const localEnd = Math.min(chunk.length, localStart + safeLength);
      if (localStart >= chunk.length) return new Uint8Array(0);
      return chunk.subarray(localStart, localEnd);
    }

    const parts: Uint8Array[] = [];
    let total = 0;
    for (let idx = firstChunkIdx; idx <= lastChunkIdx; idx++) {
      const chunk = await this.getChunk(idx);
      const chunkStart = idx * this.chunkSize;
      const sliceStart = Math.max(0, safeOffset - chunkStart);
      const sliceEnd = Math.min(chunk.length, safeOffset + safeLength - chunkStart);
      if (sliceEnd > sliceStart) {
        const slice = chunk.subarray(sliceStart, sliceEnd);
        parts.push(slice);
        total += slice.length;
      }
      if (chunk.length < this.chunkSize) break;
    }

    const result = new Uint8Array(total);
    let pos = 0;
    for (const part of parts) {
      result.set(part, pos);
      pos += part.length;
    }
    return result;
  }

  private async getChunk(chunkIndex: number): Promise<Uint8Array> {
    const existing = this.cache.get(chunkIndex);
    if (existing) {
      // Refresh LRU order
      this.cache.delete(chunkIndex);
      this.cache.set(chunkIndex, existing);
      return existing.data;
    }

    const data = await this.accessor.readChunk(chunkIndex * this.chunkSize, this.chunkSize);
    if (this.closed) {
      return data;
    }

    let lease: MemoryLease | null = null;
    if (this.budgetManager) {
      lease = this.budgetManager.tryAcquire(data.byteLength, `hex-chunk-${chunkIndex}`);
      if (!lease) {
        // Evict oldest until space fits, or return uncached
        this.evictOldest();
        lease = this.budgetManager.tryAcquire(data.byteLength, `hex-chunk-${chunkIndex}`);
      }
    }

    if (!this.budgetManager || lease) {
      while (this.cache.size >= this.maxCachedChunks) {
        this.evictOldest();
      }
      this.cache.set(chunkIndex, { data, lease });
    }

    return data;
  }

  private evictOldest(): void {
    const oldestKey = this.cache.keys().next().value;
    if (oldestKey === undefined) return;
    const entry = this.cache.get(oldestKey);
    this.cache.delete(oldestKey);
    entry?.lease?.release();
  }

  clearCache(): void {
    for (const entry of this.cache.values()) {
      entry.lease?.release();
    }
    this.cache.clear();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.clearCache();
    await this.accessor.close();
  }
}
