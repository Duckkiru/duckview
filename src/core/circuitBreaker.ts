// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

interface CrashRecord {
  fingerprint: string;
  timestamps: number[];
  lockedUntil: number;
  lastReason: string;
}

export interface CircuitState {
  isOpen: boolean;
  failureCount: number;
  lastReason?: string;
}

export class CircuitBreaker {
  private readonly records = new Map<string, CrashRecord>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(maxFailures = 3, windowMs = 5 * 60 * 1000, now: () => number = Date.now) {
    this.maxFailures = Math.max(1, maxFailures);
    this.windowMs = Math.max(1000, windowMs);
    this.now = now;
  }

  check(uri: string, fingerprint: string): CircuitState {
    const rec = this.records.get(uri);
    if (!rec) {
      return { isOpen: false, failureCount: 0 };
    }
    if (rec.fingerprint !== fingerprint) {
      // File changed on disk — reset breaker automatically
      this.records.delete(uri);
      return { isOpen: false, failureCount: 0 };
    }

    const currentTime = this.now();
    rec.timestamps = rec.timestamps.filter((t) => currentTime - t <= this.windowMs);

    if (rec.lockedUntil > currentTime || rec.timestamps.length >= this.maxFailures) {
      return {
        isOpen: true,
        failureCount: rec.timestamps.length,
        lastReason: rec.lastReason,
      };
    }

    return {
      isOpen: false,
      failureCount: rec.timestamps.length,
      lastReason: rec.lastReason,
    };
  }

  recordFailure(uri: string, fingerprint: string, reason: string): CircuitState {
    const currentTime = this.now();
    let rec = this.records.get(uri);
    if (!rec || rec.fingerprint !== fingerprint) {
      rec = {
        fingerprint,
        timestamps: [],
        lockedUntil: 0,
        lastReason: reason,
      };
      this.records.set(uri, rec);
    }

    rec.timestamps = rec.timestamps.filter((t) => currentTime - t <= this.windowMs);
    rec.timestamps.push(currentTime);
    rec.lastReason = reason;

    const isOpen = rec.timestamps.length >= this.maxFailures;
    if (isOpen) {
      rec.lockedUntil = currentTime + this.windowMs;
    }

    return {
      isOpen,
      failureCount: rec.timestamps.length,
      lastReason: rec.lastReason,
    };
  }

  reset(uri: string): void {
    this.records.delete(uri);
  }
}
