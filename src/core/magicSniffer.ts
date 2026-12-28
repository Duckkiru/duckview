// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

export interface MagicSniffResult {
  ext: string;
  mime: string;
}

function startsWithBytes(buf: Uint8Array, sig: readonly number[], offset = 0): boolean {
  if (buf.byteLength < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function readAscii(buf: Uint8Array, start: number, len: number): string {
  if (buf.byteLength < start + len) return '';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(buf[start + i]);
  }
  return out;
}

function sniffZipSubtype(buf: Uint8Array): MagicSniffResult {
  // Inspect up to first 8 KB of local ZIP headers for container signatures (ODF, EPUB, OOXML)
  const scanLen = Math.min(buf.byteLength, 8192);
  const sample = Buffer.from(buf.subarray(0, scanLen)).toString('latin1');

  if (sample.includes('mimetypeapplication/epub+zip')) {
    return { ext: 'epub', mime: 'application/epub+zip' };
  }
  if (sample.includes('mimetypeapplication/vnd.oasis.opendocument.spreadsheet')) {
    return { ext: 'ods', mime: 'application/vnd.oasis.opendocument.spreadsheet' };
  }
  if (sample.includes('mimetypeapplication/vnd.oasis.opendocument.text')) {
    return { ext: 'odt', mime: 'application/vnd.oasis.opendocument.text' };
  }
  if (sample.includes('mimetypeapplication/vnd.oasis.opendocument.presentation')) {
    return { ext: 'odp', mime: 'application/vnd.oasis.opendocument.presentation' };
  }
  if (sample.includes('xl/workbook.xml') || sample.includes('xl/worksheets/')) {
    return {
      ext: 'xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }
  if (sample.includes('word/document.xml') || sample.includes('word/_rels/')) {
    return {
      ext: 'docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  if (sample.includes('ppt/presentation.xml') || sample.includes('ppt/slides/')) {
    return {
      ext: 'pptx',
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    };
  }
  return { ext: 'zip', mime: 'application/zip' };
}

function sniffIsoBmff(buf: Uint8Array): MagicSniffResult | undefined {
  if (buf.byteLength < 12 || readAscii(buf, 4, 4) !== 'ftyp') return undefined;
  const brand = readAscii(buf, 8, 4);
  const compatEnd = Math.min(buf.byteLength, 64);
  const brands = readAscii(buf, 8, Math.max(4, compatEnd - 8));

  if (brand === 'avif' || brand === 'avis' || brands.includes('avif')) {
    return { ext: 'avif', mime: 'image/avif' };
  }
  if (brand === 'heic' || brand === 'heix' || brand === 'mif1' || brand === 'msf1') {
    return { ext: 'heic', mime: 'image/heic' };
  }
  if (brand === 'M4A ' || brand === 'M4B ') {
    return { ext: 'm4a', mime: 'audio/mp4' };
  }
  if (brand === 'qt  ') {
    return { ext: 'mov', mime: 'video/quicktime' };
  }
  return { ext: 'mp4', mime: 'video/mp4' };
}

/**
 * Pure synchronous magic-byte sniffer replacing `file-type`.
 * Zero external dependencies; inspects leading header bytes only (safe on multi-GB files).
 */
export function sniffMagicBytes(buf: Uint8Array): MagicSniffResult | undefined {
  const len = buf.byteLength;
  if (len < 2) return undefined;

  // SQLite 3
  if (len >= 16 && readAscii(buf, 0, 16) === 'SQLite format 3\0') {
    return { ext: 'sqlite', mime: 'application/vnd.sqlite3' };
  }

  // Apache Parquet
  if (len >= 4 && readAscii(buf, 0, 4) === 'PAR1') {
    return { ext: 'parquet', mime: 'application/vnd.apache.parquet' };
  }

  // PDF
  if (len >= 5 && readAscii(buf, 0, 5) === '%PDF-') {
    return { ext: 'pdf', mime: 'application/pdf' };
  }

  // ZIP / OOXML / ODF / EPUB / APK / XAPK
  if (
    startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(buf, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(buf, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return sniffZipSubtype(buf);
  }

  // Compound File Binary (OLE2: legacy .xls, .doc, .ppt, .msg)
  if (startsWithBytes(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return { ext: 'cfb', mime: 'application/x-cfb' };
  }

  // KeePass KDBX
  if (startsWithBytes(buf, [0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5])) {
    return { ext: 'kdbx', mime: 'application/x-keepass2' };
  }

  // Archives: Gzip, 7-Zip, RAR, Bzip2, XZ, Zstd, TAR
  if (startsWithBytes(buf, [0x1f, 0x8b])) {
    return { ext: 'gz', mime: 'application/gzip' };
  }
  if (startsWithBytes(buf, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return { ext: '7z', mime: 'application/x-7z-compressed' };
  }
  if (startsWithBytes(buf, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) {
    return { ext: 'rar', mime: 'application/vnd.rar' };
  }
  if (startsWithBytes(buf, [0x42, 0x5a, 0x68])) {
    return { ext: 'bz2', mime: 'application/x-bzip2' };
  }
  if (startsWithBytes(buf, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) {
    return { ext: 'xz', mime: 'application/x-xz' };
  }
  if (startsWithBytes(buf, [0x28, 0xb5, 0x2f, 0xfd])) {
    return { ext: 'zst', mime: 'application/zstd' };
  }
  if (len >= 262 && readAscii(buf, 257, 5) === 'ustar') {
    return { ext: 'tar', mime: 'application/x-tar' };
  }

  // Images
  if (startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (startsWithBytes(buf, [0xff, 0xd8, 0xff])) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (len >= 6 && (readAscii(buf, 0, 6) === 'GIF87a' || readAscii(buf, 0, 6) === 'GIF89a')) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (len >= 12 && readAscii(buf, 0, 4) === 'RIFF') {
    const sub = readAscii(buf, 8, 4);
    if (sub === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
    if (sub === 'WAVE') return { ext: 'wav', mime: 'audio/wav' };
    if (sub === 'AVI ') return { ext: 'avi', mime: 'video/x-msvideo' };
  }
  if (startsWithBytes(buf, [0x42, 0x4d]) && len >= 14) {
    return { ext: 'bmp', mime: 'image/bmp' };
  }
  if (startsWithBytes(buf, [0x00, 0x00, 0x01, 0x00])) {
    return { ext: 'ico', mime: 'image/x-icon' };
  }
  if (
    startsWithBytes(buf, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWithBytes(buf, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return { ext: 'tif', mime: 'image/tiff' };
  }
  if (len >= 4 && readAscii(buf, 0, 4) === '8BPS') {
    return { ext: 'psd', mime: 'image/vnd.adobe.photoshop' };
  }

  // ISO BMFF (MP4, MOV, M4A, AVIF, HEIC)
  const bmff = sniffIsoBmff(buf);
  if (bmff) return bmff;

  // EBML (WebM / MKV)
  if (startsWithBytes(buf, [0x1a, 0x45, 0xdf, 0xa3])) {
    const ebmlSample = Buffer.from(buf.subarray(0, Math.min(len, 128))).toString('latin1');
    if (ebmlSample.includes('webm')) return { ext: 'webm', mime: 'video/webm' };
    return { ext: 'mkv', mime: 'video/x-matroska' };
  }

  // Audio
  if (len >= 4 && readAscii(buf, 0, 4) === 'fLaC') {
    return { ext: 'flac', mime: 'audio/flac' };
  }
  if (len >= 4 && readAscii(buf, 0, 4) === 'OggS') {
    return { ext: 'ogg', mime: 'audio/ogg' };
  }
  if (
    (len >= 3 && readAscii(buf, 0, 3) === 'ID3') ||
    startsWithBytes(buf, [0xff, 0xfb]) ||
    startsWithBytes(buf, [0xff, 0xf3]) ||
    startsWithBytes(buf, [0xff, 0xf2])
  ) {
    return { ext: 'mp3', mime: 'audio/mpeg' };
  }
  if (startsWithBytes(buf, [0xff, 0xf1]) || startsWithBytes(buf, [0xff, 0xf9])) {
    return { ext: 'aac', mime: 'audio/aac' };
  }

  // Fonts
  if (len >= 4 && readAscii(buf, 0, 4) === 'wOF2') {
    return { ext: 'woff2', mime: 'font/woff2' };
  }
  if (len >= 4 && readAscii(buf, 0, 4) === 'wOFF') {
    return { ext: 'woff', mime: 'font/woff' };
  }
  if (len >= 4 && readAscii(buf, 0, 4) === 'OTTO') {
    return { ext: 'otf', mime: 'font/otf' };
  }
  if (startsWithBytes(buf, [0x00, 0x01, 0x00, 0x00, 0x00])) {
    return { ext: 'ttf', mime: 'font/ttf' };
  }

  // RTF
  if (len >= 5 && readAscii(buf, 0, 5) === '{\\rtf') {
    return { ext: 'rtf', mime: 'application/rtf' };
  }

  // WebAssembly & Binaries
  if (startsWithBytes(buf, [0x00, 0x61, 0x73, 0x6d])) {
    return { ext: 'wasm', mime: 'application/wasm' };
  }
  if (startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46])) {
    return { ext: 'elf', mime: 'application/x-elf' };
  }

  return undefined;
}
