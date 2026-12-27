// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import type { SqlitePayload } from '../core/protocol';

const SQLITE_WASM_MAX_BYTES = 500 * 1024 * 1024; // 500 MB hard cap per v5 spec

export function inspectSqliteHeader(headerBytes: Uint8Array): string {
  if (headerBytes.byteLength < 100) {
    return 'File too small to contain a valid 100-byte SQLite 3 header.';
  }
  const magic = Buffer.from(headerBytes.subarray(0, 16)).toString('ascii');
  if (magic !== 'SQLite format 3\0') {
    return 'Not a standard SQLite 3 header.';
  }
  const dv = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
  const rawPageSize = dv.getUint16(16, false);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  const pageCount = dv.getUint32(28, false);
  const encCode = dv.getUint32(56, false);
  const encName = encCode === 1 ? 'UTF-8' : encCode === 2 ? 'UTF-16le' : encCode === 3 ? 'UTF-16be' : `code(${encCode})`;
  const appId = dv.getUint32(68, false);
  return `SQLite 3 · Page size: ${pageSize} B · Pages: ${pageCount} · Encoding: ${encName} · AppID: 0x${appId.toString(16)}`;
}

export function createSqlitePayload(params: {
  headerBytes: Uint8Array;
  fullBytes?: Uint8Array;
  fileSize: number;
}): SqlitePayload {
  const headerSummary = inspectSqliteHeader(params.headerBytes);
  const overWasmCap = params.fileSize > SQLITE_WASM_MAX_BYTES;
  const warnings: string[] = [];

  if (overWasmCap) {
    warnings.push(
      `Database (${Math.round(params.fileSize / (1024 * 1024))} MB) exceeds 500 MB WASM cap. Showing header metadata only; use sqlite3 CLI for full queries.`,
    );
  }

  return {
    kind: 'sqlite',
    dbBase64: !overWasmCap && params.fullBytes ? Buffer.from(params.fullBytes).toString('base64') : undefined,
    fileSize: params.fileSize,
    overWasmCap,
    headerSummary,
    warnings,
  };
}
