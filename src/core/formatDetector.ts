// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { extname } from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import type { ViewerKind } from './protocol';

export interface FormatDetectionResult {
  extension: string;
  detectedMime: string;
  detectedExt?: string;
  viewerKind: ViewerKind;
  availableViews: ViewerKind[];
  isLegacyFormat: boolean;
  saveTargetExt?: string;
}

const SPREADSHEET_EXTS = new Set(['.xlsx', '.xlsm', '.xls', '.xlsb', '.ods', '.csv', '.tsv', '.parquet']);
const WORD_EXTS = new Set(['.docx', '.docm', '.doc', '.odt', '.rtf']);
const PRESENTATION_EXTS = new Set(['.pptx', '.pptm', '.ppt', '.odp']);
const PDF_EXTS = new Set(['.pdf']);
const SVG_EXTS = new Set(['.svg']);
const ARCHIVE_EXTS = new Set(['.zip', '.jar', '.war', '.ipa', '.whl', '.vsix', '.nupkg', '.tar', '.gz', '.tgz']);
const XAPK_EXTS = new Set(['.xapk', '.apkm', '.apks', '.aab', '.apk']);
const ENCRYPTED_EXTS = new Set(['.gpg', '.pgp', '.asc', '.age', '.enc', '.aes', '.vault', '.kdbx', '.kdb']);
const SQLITE_EXTS = new Set(['.sqlite', '.sqlite3', '.db', '.s3db']);
const SQL_DUMP_EXTS = new Set(['.sql']);
const EPUB_EXTS = new Set(['.epub']);
const NOTEBOOK_EXTS = new Set(['.ipynb']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico', '.tiff', '.tif']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv']);
const FONT_EXTS = new Set(['.ttf', '.otf', '.woff', '.woff2']);
const EMAIL_EXTS = new Set(['.eml', '.ics', '.vcf']);
const CERT_EXTS = new Set(['.pem', '.crt', '.cer', '.der', '.p12', '.pfx']);
const TEXT_EXTS = new Set(['.xml', '.json', '.yaml', '.yml', '.txt', '.log', '.md', '.ini', '.toml', '.html', '.htm']);

function looksLikeSqlite(headBytes: Uint8Array): boolean {
  if (headBytes.byteLength < 16) return false;
  return Buffer.from(headBytes.subarray(0, 16)).toString('ascii') === 'SQLite format 3\0';
}

function looksLikeText(headBytes: Uint8Array): boolean {
  if (headBytes.byteLength === 0) return true;
  if (
    headBytes.byteLength >= 2 &&
    ((headBytes[0] === 0xff && headBytes[1] === 0xfe) || (headBytes[0] === 0xfe && headBytes[1] === 0xff))
  ) {
    return true;
  }
  const len = Math.min(headBytes.byteLength, 1024);
  let suspiciousControl = 0;
  for (let i = 0; i < len; i++) {
    const b = headBytes[i];
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) {
      suspiciousControl++;
    }
  }
  return suspiciousControl / len < 0.05;
}

function looksLikeSvg(headBytes: Uint8Array): boolean {
  const sample = Buffer.from(headBytes.subarray(0, Math.min(headBytes.length, 512))).toString('utf8').trimStart();
  return /^<svg\b/i.test(sample) || (/^<\?xml\b/i.test(sample) && /<svg\b/i.test(sample));
}

function looksLikeRtf(headBytes: Uint8Array): boolean {
  const sample = Buffer.from(headBytes.subarray(0, Math.min(headBytes.length, 16))).toString('ascii');
  return sample.startsWith('{\\rtf');
}

function looksLikeEncryptedMagic(headBytes: Uint8Array): boolean {
  if (headBytes.byteLength >= 8) {
    // KeePass KDBX 03 D9 A2 9A 67 FB 4B B5
    if (
      headBytes[0] === 0x03 &&
      headBytes[1] === 0xd9 &&
      headBytes[2] === 0xa2 &&
      headBytes[3] === 0x9a &&
      headBytes[4] === 0x67 &&
      headBytes[5] === 0xfb &&
      headBytes[6] === 0x4b &&
      headBytes[7] === 0xb5
    ) {
      return true;
    }
  }
  const headText = Buffer.from(headBytes.subarray(0, Math.min(headBytes.length, 64))).toString('utf8');
  return headText.startsWith('age-encryption.org/v1') || /^-----BEGIN PGP (?:MESSAGE|PRIVATE KEY BLOCK)/m.test(headText);
}

export async function detectFileFormat(
  fileName: string,
  headBytes: Uint8Array,
): Promise<FormatDetectionResult> {
  const extension = extname(fileName).toLowerCase();
  const magic = headBytes.byteLength > 0 ? await fileTypeFromBuffer(headBytes) : undefined;
  const isSqlite = looksLikeSqlite(headBytes);

  const detectedMime =
    (isSqlite ? 'application/vnd.sqlite3' : undefined) ??
    magic?.mime ??
    (looksLikeRtf(headBytes)
      ? 'application/rtf'
      : looksLikeSvg(headBytes)
        ? 'image/svg+xml'
        : looksLikeText(headBytes)
          ? 'text/plain'
          : 'application/octet-stream');
  const detectedExt = isSqlite ? '.sqlite' : magic?.ext ? `.${magic.ext}` : undefined;

  let viewerKind: ViewerKind = 'hex';

  if (isSqlite || SQLITE_EXTS.has(extension)) {
    viewerKind = 'sqlite';
  } else if (SQL_DUMP_EXTS.has(extension)) {
    viewerKind = 'sqlDump';
  } else if (XAPK_EXTS.has(extension)) {
    viewerKind = 'xapk';
  } else if (ENCRYPTED_EXTS.has(extension) || looksLikeEncryptedMagic(headBytes)) {
    viewerKind = 'encrypted';
  } else if (EPUB_EXTS.has(extension) || detectedMime === 'application/epub+zip') {
    viewerKind = 'epub';
  } else if (NOTEBOOK_EXTS.has(extension)) {
    viewerKind = 'notebook';
  } else if (FONT_EXTS.has(extension)) {
    viewerKind = 'font';
  } else if (EMAIL_EXTS.has(extension)) {
    viewerKind = 'email';
  } else if (CERT_EXTS.has(extension)) {
    viewerKind = 'cert';
  } else if (
    IMAGE_EXTS.has(extension) ||
    AUDIO_EXTS.has(extension) ||
    VIDEO_EXTS.has(extension) ||
    (detectedMime.startsWith('image/') && detectedMime !== 'image/svg+xml') ||
    detectedMime.startsWith('audio/') ||
    detectedMime.startsWith('video/')
  ) {
    viewerKind = 'media';
  } else if (detectedMime === 'application/pdf' || PDF_EXTS.has(extension)) {
    viewerKind = 'pdf';
  } else if (
    detectedMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    detectedMime === 'application/vnd.oasis.opendocument.spreadsheet' ||
    SPREADSHEET_EXTS.has(extension)
  ) {
    viewerKind = 'spreadsheet';
  } else if (
    detectedMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    detectedMime === 'application/vnd.oasis.opendocument.text' ||
    detectedMime === 'application/rtf' ||
    WORD_EXTS.has(extension)
  ) {
    viewerKind = 'word';
  } else if (
    detectedMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    detectedMime === 'application/vnd.oasis.opendocument.presentation' ||
    PRESENTATION_EXTS.has(extension)
  ) {
    viewerKind = 'presentation';
  } else if (SVG_EXTS.has(extension) || looksLikeSvg(headBytes)) {
    viewerKind = 'svg';
  } else if (
    detectedMime === 'application/zip' ||
    detectedMime === 'application/gzip' ||
    detectedMime === 'application/x-tar' ||
    ARCHIVE_EXTS.has(extension)
  ) {
    viewerKind = 'archive';
  } else if (TEXT_EXTS.has(extension) || looksLikeText(headBytes)) {
    viewerKind = 'text';
  } else {
    viewerKind = 'hex';
  }

  const isLegacyFormat =
    extension === '.xls' ||
    extension === '.xlsb' ||
    extension === '.doc' ||
    extension === '.ppt' ||
    extension === '.ods' ||
    extension === '.odt' ||
    extension === '.odp' ||
    extension === '.parquet';

  let saveTargetExt: string | undefined;
  if (extension === '.xls' || extension === '.xlsb' || extension === '.ods' || extension === '.parquet') {
    saveTargetExt = '.xlsx';
  } else if (extension === '.doc' || extension === '.odt') saveTargetExt = '.docx';
  else if (extension === '.ppt' || extension === '.odp') saveTargetExt = '.pptx';

  const availableViews: ViewerKind[] = [viewerKind];
  if (viewerKind === 'spreadsheet' || viewerKind === 'word' || viewerKind === 'presentation') {
    if (
      extension !== '.csv' &&
      extension !== '.tsv' &&
      extension !== '.rtf' &&
      extension !== '.doc' &&
      extension !== '.xls' &&
      extension !== '.ppt'
    ) {
      availableViews.push('archive');
    }
  }
  if (viewerKind === 'sqlDump') {
    availableViews.push('text');
  }
  if (viewerKind === 'xapk') {
    availableViews.push('archive');
  }
  if (viewerKind === 'svg' || (viewerKind === 'spreadsheet' && (extension === '.csv' || extension === '.tsv'))) {
    availableViews.push('text');
  }
  if (!availableViews.includes('hex')) {
    availableViews.push('hex');
  }

  return {
    extension,
    detectedMime,
    detectedExt,
    viewerKind,
    availableViews,
    isLegacyFormat,
    saveTargetExt,
  };
}
