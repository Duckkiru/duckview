// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { Worker } from 'node:worker_threads';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
}

export class SqliteQueryCancelledError extends Error {
  constructor(message = 'SQL query cancelled.') {
    super(message);
    this.name = 'SqliteQueryCancelledError';
  }
}

/**
 * Manages a dedicated Node `worker_threads` instance running `sqliteWorker.js`.
 * Supports true cancellation of hung SELECT queries via `worker.terminate()` and
 * clean automatic respawn preserving the latest DB bytes and editMode flag.
 */
export class SqliteWorkerClient {
  private worker: Worker | null = null;
  private pending = new Map<number, PendingCall>();
  private seq = 0;
  private lastKnownBytes: Uint8Array | null = null;
  private editModeEnabled = false;
  private disposed = false;

  constructor(
    private readonly workerScriptPath: string,
    private readonly wasmPath: string,
    private readonly maxOldGenerationSizeMb = 512,
  ) {}

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.workerScriptPath, {
      resourceLimits: {
        maxOldGenerationSizeMb: Math.min(512, Math.max(128, this.maxOldGenerationSizeMb)),
        maxYoungGenerationSizeMb: 64,
        stackSizeMb: 4,
      },
    });
    w.on('message', (msg: { id: number; ok: boolean; result?: unknown; error?: string; errorName?: string }) => {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.ok) {
        p.resolve(msg.result);
      } else {
        const err = new Error(msg.error ?? 'SQLite worker error');
        if (msg.errorName) err.name = msg.errorName;
        p.reject(err);
      }
    });
    w.on('error', (err) => {
      this.rejectAll(err);
      this.worker = null;
    });
    w.on('exit', () => {
      this.rejectAll(new SqliteQueryCancelledError('SQLite worker terminated.'));
      this.worker = null;
    });
    this.worker = w;
    return w;
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  async call<T = unknown>(
    op: string,
    params: Record<string, unknown> = {},
    timeoutMs = 20_000,
  ): Promise<T> {
    if (this.disposed) throw new Error('SqliteWorkerClient is disposed.');
    const worker = this.ensureWorker();
    const id = ++this.seq;

    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              void this.cancelAndRespawn();
              reject(new SqliteQueryCancelledError(`SQLite query timed out after ${timeoutMs} ms.`));
            }, timeoutMs)
          : null;

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      worker.postMessage({ id, op, ...params });
    });
  }

  async open(bytes: Uint8Array): Promise<void> {
    this.lastKnownBytes = bytes;
    this.editModeEnabled = false;
    await this.call('open', { bytes, wasmPath: this.wasmPath }, 30_000);
  }

  async setEditMode(enabled: boolean): Promise<void> {
    this.editModeEnabled = enabled;
    await this.call('setEditMode', { enabled }, 10_000);
  }

  updateCachedBytes(bytes: Uint8Array): void {
    this.lastKnownBytes = bytes;
  }

  /**
   * Truly interrupts a hung SELECT query by terminating the worker thread,
   * then respawns it cleanly from `lastKnownBytes` and restores `editModeEnabled`.
   */
  async cancelAndRespawn(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    this.rejectAll(new SqliteQueryCancelledError());
    if (w) {
      await w.terminate().catch(() => {});
    }
    if (!this.disposed && this.lastKnownBytes) {
      await this.call('open', { bytes: this.lastKnownBytes, wasmPath: this.wasmPath }, 30_000);
      if (this.editModeEnabled) {
        await this.call('setEditMode', { enabled: true }, 10_000);
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const w = this.worker;
    this.worker = null;
    this.lastKnownBytes = null;
    this.rejectAll(new Error('SQLite worker disposed.'));
    if (w) {
      await w.terminate().catch(() => {});
    }
  }
}
