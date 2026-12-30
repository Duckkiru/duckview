// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { Worker, type ResourceLimits } from 'node:worker_threads';
import { cpus } from 'node:os';

export interface WorkerPoolOptions {
  workerScriptPath: string;
  maxWorkers?: number;
  maxOldGenerationSizeMb?: number;
  maxYoungGenerationSizeMb?: number;
  stackSizeMb?: number;
}

export interface WorkerTaskOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class WorkerOomOrCrashError extends Error {
  constructor(
    public readonly isOom: boolean,
    message: string,
  ) {
    super(message);
    this.name = 'WorkerOomOrCrashError';
  }
}

/**
 * Computes safe worker pool concurrency.
 * Guarantees at least 1 worker even on single-vCPU CI / container hosts.
 */
export function computeWorkerPoolSize(cpuCount: number = cpus().length): number {
  return Math.max(1, Math.min(2, cpuCount - 1));
}

interface QueuedJob<TReq, TRes> {
  payload: TReq;
  options: WorkerTaskOptions;
  resolve: (value: TRes) => void;
  reject: (err: Error) => void;
}

/**
 * Bounded Node.js worker_threads pool with V8 heap resourceLimits, timeout, cancellation,
 * and automatic clean respawn on worker crash/OOM.
 *
 * Note: Node `resourceLimits` caps V8 JS heap memory only — it does not bound off-heap
 * native/ArrayBuffer/WASM allocations and is not a full OS-level sandbox.
 */
export class WorkerPool<TReq = unknown, TRes = unknown> {
  private readonly scriptPath: string;
  private readonly maxWorkers: number;
  private readonly resourceLimits: ResourceLimits;
  private readonly idleWorkers: Worker[] = [];
  private activeWorkers = 0;
  private readonly queue: Array<QueuedJob<TReq, TRes>> = [];
  private disposed = false;

  constructor(options: WorkerPoolOptions) {
    this.scriptPath = options.workerScriptPath;
    this.maxWorkers = Math.max(1, options.maxWorkers ?? computeWorkerPoolSize());
    this.resourceLimits = {
      maxOldGenerationSizeMb: Math.min(512, Math.max(64, options.maxOldGenerationSizeMb ?? 256)),
      maxYoungGenerationSizeMb: Math.min(64, Math.max(16, options.maxYoungGenerationSizeMb ?? 32)),
      stackSizeMb: options.stackSizeMb ?? 4,
    };
  }

  getSize(): number {
    return this.maxWorkers;
  }

  run(payload: TReq, options: WorkerTaskOptions = {}): Promise<TRes> {
    if (this.disposed) {
      return Promise.reject(new Error('WorkerPool has been disposed.'));
    }
    if (options.signal?.aborted) {
      return Promise.reject(new Error('Worker task aborted before execution.'));
    }

    return new Promise<TRes>((resolve, reject) => {
      const job: QueuedJob<TReq, TRes> = { payload, options, resolve, reject };
      this.queue.push(job);
      this.pump();
    });
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.queue.length > 0 && (this.idleWorkers.length > 0 || this.activeWorkers < this.maxWorkers)) {
      const job = this.queue.shift()!;
      if (job.options.signal?.aborted) {
        job.reject(new Error('Worker task aborted while queued.'));
        continue;
      }

      const worker = this.idleWorkers.pop() ?? this.spawnWorker();
      this.executeOnWorker(worker, job);
    }
  }

  private spawnWorker(): Worker {
    this.activeWorkers++;
    const worker = new Worker(this.scriptPath, {
      resourceLimits: this.resourceLimits,
    });
    // Ensure a worker that dies while sitting in `idleWorkers` is evicted immediately
    // instead of being handed to a future file open and stalling until timeout.
    worker.on('exit', () => {
      const idx = this.idleWorkers.indexOf(worker);
      if (idx !== -1) {
        this.idleWorkers.splice(idx, 1);
        this.activeWorkers = Math.max(0, this.activeWorkers - 1);
      }
    });
    return worker;
  }

  private executeOnWorker(worker: Worker, job: QueuedJob<TReq, TRes>): void {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const onMessage = (msg: { ok: boolean; result?: TRes; error?: string; errorName?: string }) => {
      if (settled) return;
      settled = true;
      cleanupListeners();

      if (this.disposed) {
        this.activeWorkers = Math.max(0, this.activeWorkers - 1);
        worker.terminate().catch(() => {});
      } else {
        this.idleWorkers.push(worker);
      }

      if (msg && msg.ok) {
        job.resolve(msg.result as TRes);
      } else {
        const err = new Error(msg?.error ?? 'Unknown worker error');
        if (msg?.errorName) err.name = msg.errorName;
        job.reject(err);
      }
      this.pump();
    };

    const onError = (err: Error & { code?: string }) => {
      const isOom = err.code === 'ERR_WORKER_OUT_OF_MEMORY' || /out of memory|heap/i.test(err.message);
      killAndFinish(new WorkerOomOrCrashError(isOom, `Worker failed (${err.code ?? 'error'}): ${err.message}`));
    };

    const onExit = (code: number) => {
      if (!settled) {
        killAndFinish(new WorkerOomOrCrashError(code !== 0, `Worker exited unexpectedly with code ${code}.`));
      }
    };

    const cleanupListeners = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
      if (job.options.signal && onAbort) {
        job.options.signal.removeEventListener('abort', onAbort);
      }
    };

    const killAndFinish = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      const idx = this.idleWorkers.indexOf(worker);
      if (idx !== -1) this.idleWorkers.splice(idx, 1);
      this.activeWorkers = Math.max(0, this.activeWorkers - 1);
      worker.terminate().catch(() => {});
      job.reject(err);
      this.pump();
    };

    const onAbort = () => {
      killAndFinish(new Error('Worker task cancelled by caller.'));
    };

    if (job.options.signal) {
      job.options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const timeoutMs = job.options.timeoutMs ?? 20_000;
    timer = setTimeout(() => {
      killAndFinish(new WorkerOomOrCrashError(false, `Worker timed out after ${timeoutMs} ms.`));
    }, timeoutMs);

    worker.once('message', onMessage);
    worker.once('error', onError);
    worker.once('exit', onExit);

    worker.postMessage(job.payload);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    while (this.queue.length > 0) {
      this.queue.shift()!.reject(new Error('WorkerPool disposed.'));
    }
    const toClose = this.idleWorkers.splice(0);
    this.activeWorkers = 0;
    await Promise.all(toClose.map((w) => w.terminate().catch(() => {})));
  }
}
