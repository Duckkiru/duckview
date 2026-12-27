// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

/**
 * Holds sensitive byte secrets (such as PKCS#12 / PFX decryption passwords) in a mutable Uint8Array
 * and guarantees zeroing out the buffer inside `finally`.
 *
 * Security note: JavaScript `string` primitives are immutable and cannot be deterministically zeroed.
 * Callers should pass UTF-8 encoded `Uint8Array` directly from Webview/IPC and avoid copying secrets
 * into long-lived JS strings wherever the underlying crypto API permits Buffer/Uint8Array.
 */
export class SecretBuffer {
  private buf: Uint8Array;
  private disposed = false;

  constructor(source: Uint8Array) {
    this.buf = new Uint8Array(source.byteLength);
    this.buf.set(source);
  }

  static fromUtf8(text: string): SecretBuffer {
    const encoded = new TextEncoder().encode(text);
    const secret = new SecretBuffer(encoded);
    encoded.fill(0);
    return secret;
  }

  get byteLength(): number {
    return this.disposed ? 0 : this.buf.byteLength;
  }

  get isZeroed(): boolean {
    return this.disposed;
  }

  /**
   * Executes `fn` with access to the raw bytes and unconditionally zeroes out the buffer in `finally`.
   */
  async useOnce<T>(fn: (bytes: Uint8Array) => T | Promise<T>): Promise<T> {
    if (this.disposed) {
      throw new Error('SecretBuffer has already been zeroed and disposed.');
    }
    try {
      return await fn(this.buf);
    } finally {
      this.zeroOut();
    }
  }

  zeroOut(): void {
    if (this.disposed) return;
    this.buf.fill(0);
    this.disposed = true;
  }
}
