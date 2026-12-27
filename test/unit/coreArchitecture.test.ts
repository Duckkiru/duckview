import { describe, expect, it } from 'vitest';
import iconv from 'iconv-lite';
import { ChunkedReader } from '../../src/core/chunkedReader';
import { CircuitBreaker } from '../../src/core/circuitBreaker';
import { detectAndDecodeBuffer } from '../../src/core/encodingDetector';
import { VscodeFsAccessor } from '../../src/core/fileAccessor';
import { MemoryBudgetManager } from '../../src/core/memoryBudgetManager';
import { OpenQueue, OpenQueueOverflowError } from '../../src/core/openQueue';
import { computeWorkerPoolSize } from '../../src/core/workerPool';

describe('Core Architecture & Stability Guards', () => {
  it('computes safe worker pool size including 1-vCPU hosts', () => {
    expect(computeWorkerPoolSize(1)).toBe(1);
    expect(computeWorkerPoolSize(2)).toBe(1);
    expect(computeWorkerPoolSize(4)).toBe(2);
    expect(computeWorkerPoolSize(16)).toBe(2);
  });

  it('enforces global MemoryBudgetManager cap across leases and releases cleanly', () => {
    const mgr = new MemoryBudgetManager(64); // 64 MB
    const l1 = mgr.tryAcquire(40 * 1024 * 1024, 'tab1');
    expect(l1).not.toBeNull();

    // 40 + 30 > 64 -> rejected
    const l2 = mgr.tryAcquire(30 * 1024 * 1024, 'tab2');
    expect(l2).toBeNull();

    l1!.release();
    expect(mgr.getSnapshot().usedBytes).toBe(0);

    const l3 = mgr.tryAcquire(30 * 1024 * 1024, 'tab2');
    expect(l3).not.toBeNull();
    l3!.release();
  });

  it('enforces OpenQueue maxConcurrentOpens, overflow cap, and abort while queued', async () => {
    const queue = new OpenQueue(2, 1);
    const s1 = await queue.acquire();
    const s2 = await queue.acquire();

    const ac = new AbortController();
    const p3 = queue.acquire(ac.signal); // fills waiting slot (1/1)

    await expect(queue.acquire()).rejects.toThrow(OpenQueueOverflowError);

    ac.abort();
    await expect(p3).rejects.toThrow(/aborted/i);

    s1.release();
    s2.release();
    expect(queue.getStats().active).toBe(0);
  });

  it('trips CircuitBreaker after 3 failures and auto-resets when file fingerprint changes', () => {
    let fakeNow = 10_000;
    const breaker = new CircuitBreaker(3, 5 * 60 * 1000, () => fakeNow);

    breaker.recordFailure('file:///bad.xlsx', '1000:100', 'ERR_WORKER_OUT_OF_MEMORY');
    breaker.recordFailure('file:///bad.xlsx', '1000:100', 'ERR_WORKER_OUT_OF_MEMORY');
    expect(breaker.check('file:///bad.xlsx', '1000:100').isOpen).toBe(false);

    breaker.recordFailure('file:///bad.xlsx', '1000:100', 'ERR_WORKER_OUT_OF_MEMORY');
    expect(breaker.check('file:///bad.xlsx', '1000:100').isOpen).toBe(true);

    // File modified on disk -> fingerprint changes -> breaker unlocks automatically
    expect(breaker.check('file:///bad.xlsx', '1024:200').isOpen).toBe(false);
    fakeNow += 1000;
  });

  it('detects non-UTF-8 encodings (UTF-16LE, Windows-1252, Shift-JIS) and Vietnamese UTF-8', () => {
    const vnUtf8 = new Uint8Array(Buffer.from('Xin chào Antigravity IDE tiếng Việt!', 'utf8'));
    expect(detectAndDecodeBuffer(vnUtf8)).toMatchObject({
      encoding: 'utf-8',
      text: 'Xin chào Antigravity IDE tiếng Việt!',
    });

    const utf16 = new Uint8Array(iconv.encode('Hello UTF-16', 'utf-16le', { addBOM: true }));
    expect(detectAndDecodeBuffer(utf16)).toMatchObject({
      encoding: 'utf-16le',
      text: 'Hello UTF-16',
      bomDetected: true,
    });

    const sjis = new Uint8Array(iconv.encode('日本語テストデータ Shift-JIS 文字列', 'shiftjis'));
    const sjisDecoded = detectAndDecodeBuffer(sjis);
    expect(sjisDecoded.text).toContain('日本語');

    const win1252 = new Uint8Array(iconv.encode('Café résumé naïve — 100€', 'win1252'));
    const winDecoded = detectAndDecodeBuffer(win1252, 'win1252');
    expect(winDecoded.text).toBe('Café résumé naïve — 100€');
  });

  it('supports VscodeFsAccessor (Remote/WSL/Web) and releases MemoryBudget on ChunkedReader.close()', async () => {
    const data = new Uint8Array(200 * 1024);
    for (let i = 0; i < data.length; i++) data[i] = i & 0xff;

    const fakeUri = {
      scheme: 'vscode-remote',
      fsPath: '/workspace/remote.bin',
      path: '/workspace/remote.bin',
      toString: () => 'vscode-remote://ssh+host/workspace/remote.bin',
    };
    const accessor = new VscodeFsAccessor(fakeUri, {
      stat: async () => ({ size: data.byteLength, mtime: 12345 }),
      readFile: async () => data,
    });

    const budget = new MemoryBudgetManager(64);
    const reader = new ChunkedReader(accessor, { chunkSize: 64 * 1024, maxCachedChunks: 4, budgetManager: budget });
    const slice = await reader.readRange(70_000, 16);
    expect(slice.byteLength).toBe(16);
    expect(slice[0]).toBe(70_000 & 0xff);
    expect(budget.getSnapshot().usedBytes).toBeGreaterThan(0);

    await reader.close();
    expect(budget.getSnapshot().usedBytes).toBe(0);
  });
});
