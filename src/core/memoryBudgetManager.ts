// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

export interface MemoryLease {
  readonly id: string;
  readonly bytes: number;
  release(): void;
}

export interface MemoryBudgetSnapshot {
  usedBytes: number;
  limitBytes: number;
  activeLeases: number;
}

export class MemoryBudgetManager {
  private readonly leases = new Map<string, number>();
  private usedBytes = 0;
  private limitBytes: number;
  private seq = 0;

  constructor(limitMb = 1024) {
    this.limitBytes = Math.max(64, limitMb) * 1024 * 1024;
  }

  setLimitMb(limitMb: number): void {
    this.limitBytes = Math.max(64, limitMb) * 1024 * 1024;
  }

  tryAcquire(bytes: number, label = 'lease'): MemoryLease | null {
    const requested = Math.max(0, Math.floor(bytes));
    if (this.usedBytes + requested > this.limitBytes) {
      return null;
    }
    const id = `${label}-${++this.seq}`;
    this.leases.set(id, requested);
    this.usedBytes += requested;

    let released = false;
    return {
      id,
      bytes: requested,
      release: () => {
        if (released) return;
        released = true;
        const held = this.leases.get(id);
        if (held !== undefined) {
          this.leases.delete(id);
          this.usedBytes = Math.max(0, this.usedBytes - held);
        }
      },
    };
  }

  getSnapshot(): MemoryBudgetSnapshot {
    return {
      usedBytes: this.usedBytes,
      limitBytes: this.limitBytes,
      activeLeases: this.leases.size,
    };
  }
}
