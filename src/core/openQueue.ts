// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

export interface OpenSlot {
  release(): void;
}

interface QueuedWaiter {
  resolve: (slot: OpenSlot) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class OpenQueueOverflowError extends Error {
  constructor(maxConcurrent: number, maxWaiting: number) {
    super(`Too many files opening concurrently (active limit: ${maxConcurrent}, queue limit: ${maxWaiting}). Close unused tabs and try again.`);
    this.name = 'OpenQueueOverflowError';
  }
}

export class OpenQueue {
  private active = 0;
  private readonly waiters: QueuedWaiter[] = [];
  private maxConcurrent: number;
  private readonly maxWaiting: number;

  constructor(maxConcurrent = 8, maxWaiting = 32) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.maxWaiting = Math.max(1, maxWaiting);
  }

  setMaxConcurrent(maxConcurrent: number): void {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.drain();
  }

  getStats(): { active: number; waiting: number; maxConcurrent: number } {
    return {
      active: this.active,
      waiting: this.waiters.length,
      maxConcurrent: this.maxConcurrent,
    };
  }

  acquire(signal?: AbortSignal): Promise<OpenSlot> {
    if (signal?.aborted) {
      return Promise.reject(new Error('Open request aborted before slot acquisition.'));
    }

    if (this.active < this.maxConcurrent) {
      this.active++;
      return Promise.resolve(this.createSlot());
    }

    if (this.waiters.length >= this.maxWaiting) {
      return Promise.reject(new OpenQueueOverflowError(this.maxConcurrent, this.maxWaiting));
    }

    return new Promise<OpenSlot>((resolve, reject) => {
      const waiter: QueuedWaiter = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const idx = this.waiters.indexOf(waiter);
          if (idx !== -1) {
            this.waiters.splice(idx, 1);
            reject(new Error('Open request aborted while queued.'));
          }
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(waiter);
    });
  }

  private createSlot(): OpenSlot {
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.active = Math.max(0, this.active - 1);
        this.drain();
      },
    };
  }

  private drain(): void {
    while (this.active < this.maxConcurrent && this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (next.signal?.aborted) {
        continue;
      }
      this.active++;
      next.resolve(this.createSlot());
    }
  }
}
