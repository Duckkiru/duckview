// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import chardet from 'chardet';
import iconv from 'iconv-lite';

export interface DecodedTextResult {
  text: string;
  encoding: string;
  bomDetected: boolean;
}

const SUPPORTED_ENCODING_ALIASES: Record<string, string> = {
  'utf-8': 'utf-8',
  utf8: 'utf-8',
  ascii: 'utf-8',
  'us-ascii': 'utf-8',
  'utf-16le': 'utf-16le',
  'utf-16-le': 'utf-16le',
  utf16le: 'utf-16le',
  'utf-16be': 'utf-16be',
  'utf-16-be': 'utf-16be',
  utf16be: 'utf-16be',
  'utf-16': 'utf-16le',
  'windows-1252': 'win1252',
  'cp1252': 'win1252',
  'iso-8859-1': 'win1252',
  latin1: 'win1252',
  'windows-1258': 'win1258',
  'cp1258': 'win1258',
  'shift_jis': 'shiftjis',
  'shift-jis': 'shiftjis',
  sjis: 'shiftjis',
  'euc-jp': 'euc-jp',
  gbk: 'gbk',
  gb2312: 'gbk',
  gb18030: 'gb18030',
  big5: 'big5',
  'euc-kr': 'euc-kr',
  'windows-1251': 'win1251',
};

export function normalizeEncodingName(raw: string): string {
  const lower = raw.trim().toLowerCase();
  const mapped = SUPPORTED_ENCODING_ALIASES[lower] ?? lower;
  if (iconv.encodingExists(mapped)) {
    return mapped;
  }
  return 'utf-8';
}

function detectBom(bytes: Uint8Array): { encoding: string; offset: number } | null {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8', offset: 3 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: 'utf-16le', offset: 2 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: 'utf-16be', offset: 2 };
  }
  return null;
}

function detectUtf16Heuristic(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const sampleLen = Math.min(bytes.length, 512);
  if (sampleLen < 8) return null;

  let evenNulls = 0;
  let oddNulls = 0;
  let pairs = 0;
  for (let i = 0; i + 1 < sampleLen; i += 2) {
    pairs++;
    if (bytes[i] === 0) evenNulls++;
    if (bytes[i + 1] === 0) oddNulls++;
  }
  if (pairs === 0) return null;

  if (oddNulls / pairs > 0.35 && evenNulls / pairs < 0.05) {
    return 'utf-16le';
  }
  if (evenNulls / pairs > 0.35 && oddNulls / pairs < 0.05) {
    return 'utf-16be';
  }
  return null;
}

function detectXmlDeclarationEncoding(bytes: Uint8Array): string | null {
  const headLen = Math.min(bytes.length, 256);
  const asciiHead = Buffer.from(bytes.subarray(0, headLen)).toString('latin1');
  const match = asciiHead.match(/<\?xml\b[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/i);
  if (match && match[1]) {
    return normalizeEncodingName(match[1]);
  }
  return null;
}

export function detectAndDecodeBuffer(
  bytes: Uint8Array,
  overrideEncoding?: string,
): DecodedTextResult {
  if (bytes.byteLength === 0) {
    return { text: '', encoding: overrideEncoding ? normalizeEncodingName(overrideEncoding) : 'utf-8', bomDetected: false };
  }

  if (overrideEncoding) {
    const enc = normalizeEncodingName(overrideEncoding);
    const bom = detectBom(bytes);
    const slice = bom && bom.encoding === enc ? bytes.subarray(bom.offset) : bytes;
    return {
      text: iconv.decode(Buffer.from(slice), enc),
      encoding: enc,
      bomDetected: Boolean(bom),
    };
  }

  // 1. BOM first
  const bom = detectBom(bytes);
  if (bom) {
    const slice = bytes.subarray(bom.offset);
    return {
      text: iconv.decode(Buffer.from(slice), bom.encoding),
      encoding: bom.encoding,
      bomDetected: true,
    };
  }

  // 2. UTF-16 without BOM heuristic (vital for XML UTF-16 XXE detection!)
  const utf16Guess = detectUtf16Heuristic(bytes);
  if (utf16Guess) {
    return {
      text: iconv.decode(Buffer.from(bytes), utf16Guess),
      encoding: utf16Guess,
      bomDetected: false,
    };
  }

  // 3. XML encoding declaration
  const xmlDeclEnc = detectXmlDeclarationEncoding(bytes);
  if (xmlDeclEnc) {
    return {
      text: iconv.decode(Buffer.from(bytes), xmlDeclEnc),
      encoding: xmlDeclEnc,
      bomDetected: false,
    };
  }

  // 4. Valid strict UTF-8 check before heuristic chardet (avoids false positives on clean Vietnamese UTF-8)
  try {
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
    const text = utf8Decoder.decode(bytes);
    return { text, encoding: 'utf-8', bomDetected: false };
  } catch {
    // Not valid UTF-8, fall through to chardet
  }

  // 5. chardet on first 64 KB sample
  const sample = bytes.subarray(0, Math.min(bytes.length, 64 * 1024));
  const detected = chardet.detect(sample);
  const normalized = detected ? normalizeEncodingName(detected) : 'win1252';
  return {
    text: iconv.decode(Buffer.from(bytes), normalized),
    encoding: normalized,
    bomDetected: false,
  };
}
