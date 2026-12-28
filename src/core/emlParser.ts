// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import iconv from 'iconv-lite';

export interface ParsedEmailAddress {
  name: string;
  address: string;
}

export interface ParsedEmailAttachment {
  filename: string;
  mimeType: string;
  contentId?: string;
  disposition: 'attachment' | 'inline';
  content: Uint8Array;
}

export interface ParsedEmlMessage {
  subject: string;
  from?: ParsedEmailAddress;
  to: ParsedEmailAddress[];
  cc: ParsedEmailAddress[];
  date: string;
  text: string;
  html: string;
  attachments: ParsedEmailAttachment[];
  inlineCidMap: Map<string, { mimeType: string; content: Uint8Array }>;
}

const MAX_MIME_DEPTH = 12;
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const SAFE_INLINE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

function decodeBytesWithCharset(bytes: Uint8Array, rawCharset?: string): string {
  const cs = (rawCharset || 'utf-8').trim().replace(/^['"]|['"]$/g, '').toLowerCase();
  if (!cs || cs === 'utf-8' || cs === 'utf8' || cs === 'us-ascii' || cs === 'ascii') {
    return Buffer.from(bytes).toString('utf8');
  }
  if (iconv.encodingExists(cs)) {
    return iconv.decode(Buffer.from(bytes), cs);
  }
  try {
    return new TextDecoder(cs).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('utf8');
  }
}

function decodeQuotedPrintableBytes(raw: string, isHeaderQ = false): Uint8Array {
  const normalized = isHeaderQ ? raw.replace(/_/g, ' ') : raw.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    if (ch === 0x3d && i + 2 < normalized.length) {
      const hex = normalized.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(ch & 0xff);
  }
  return new Uint8Array(out);
}

/**
 * Decodes RFC 2047 encoded-words (`=?charset?B|Q?...?=`), collapsing linear whitespace
 * strictly between adjacent encoded-words per RFC 2047 §6.2.
 */
export function decodeRfc2047Header(input: string): string {
  const collapsed = input.replace(/(\?=)[ \t]+(=\?)/g, '$1$2');
  return collapsed.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_match, charset: string, encoding: string, payload: string) => {
      try {
        const bytes =
          encoding.toUpperCase() === 'B'
            ? new Uint8Array(Buffer.from(payload, 'base64'))
            : decodeQuotedPrintableBytes(payload, true);
        return decodeBytesWithCharset(bytes, charset);
      } catch {
        return payload;
      }
    },
  );
}

function splitHeaderAndBody(raw: Uint8Array): { headerText: string; bodyBytes: Uint8Array } {
  const len = raw.byteLength;
  for (let i = 0; i < len - 1; i++) {
    if (raw[i] === 0x0d && raw[i + 1] === 0x0a && i + 3 < len && raw[i + 2] === 0x0d && raw[i + 3] === 0x0a) {
      return {
        headerText: Buffer.from(raw.subarray(0, i)).toString('utf8'),
        bodyBytes: raw.subarray(i + 4),
      };
    }
    if (raw[i] === 0x0a && raw[i + 1] === 0x0a) {
      return {
        headerText: Buffer.from(raw.subarray(0, i)).toString('utf8'),
        bodyBytes: raw.subarray(i + 2),
      };
    }
  }
  return { headerText: Buffer.from(raw).toString('utf8'), bodyBytes: new Uint8Array(0) };
}

function parseHeaders(headerText: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  // Unfold RFC 5322 folded header lines
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    const list = map.get(key);
    if (list) list.push(val);
    else map.set(key, [val]);
  }
  return map;
}

function parseHeaderParams(rawValue: string): { value: string; params: Record<string, string> } {
  const params: Record<string, string> = {};
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < rawValue.length; i++) {
    const ch = rawValue[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === ';' && !inQuotes) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());

  const value = (parts[0] ?? '').toLowerCase();
  const continuations = new Map<string, Array<{ idx: number; val: string; extended: boolean }>>();

  for (let i = 1; i < parts.length; i++) {
    const eq = parts[i].indexOf('=');
    if (eq <= 0) continue;
    const rawKey = parts[i].slice(0, eq).trim().toLowerCase();
    let rawVal = parts[i].slice(eq + 1).trim();
    if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
      rawVal = rawVal.slice(1, -1);
    }

    const contMatch = rawKey.match(/^([a-z0-9_-]+)\*(\d+)(\*?)$/);
    if (contMatch) {
      const baseKey = contMatch[1];
      const idx = Number(contMatch[2]);
      const extended = contMatch[3] === '*';
      const arr = continuations.get(baseKey) ?? [];
      arr.push({ idx, val: rawVal, extended });
      continuations.set(baseKey, arr);
      continue;
    }

    if (rawKey.endsWith('*')) {
      const baseKey = rawKey.slice(0, -1);
      params[baseKey] = decodeRfc2231Value(rawVal);
    } else {
      params[rawKey] = decodeRfc2047Header(rawVal);
    }
  }

  for (const [baseKey, segments] of continuations) {
    segments.sort((a, b) => a.idx - b.idx);
    const combined = segments.map((s) => s.val).join('');
    params[baseKey] = segments[0]?.extended ? decodeRfc2231Value(combined) : decodeRfc2047Header(combined);
  }

  return { value, params };
}

function decodeRfc2231Value(raw: string): string {
  const m = raw.match(/^([^']*)'[^']*'(.*)$/);
  if (!m) return decodeRfc2047Header(raw);
  const charset = m[1] || 'utf-8';
  const encoded = m[2];
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%' && i + 2 < encoded.length && /^[0-9A-Fa-f]{2}$/.test(encoded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(encoded.charCodeAt(i) & 0xff);
    }
  }
  return decodeBytesWithCharset(new Uint8Array(bytes), charset);
}

function parseAddressList(rawHeader?: string): ParsedEmailAddress[] {
  if (!rawHeader) return [];
  const items: string[] = [];
  let cur = '';
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < rawHeader.length; i++) {
    const ch = rawHeader[i];
    if (ch === '"' && rawHeader[i - 1] !== '\\') inQuotes = !inQuotes;
    if (!inQuotes) {
      if (ch === '<') angleDepth++;
      else if (ch === '>' && angleDepth > 0) angleDepth--;
      else if (ch === ',' && angleDepth === 0) {
        if (cur.trim()) items.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());

  return items
    .map((entry) => {
      const angleMatch = entry.match(/^(.*?)<([^>]+)>$/);
      if (angleMatch) {
        let name = angleMatch[1].trim();
        if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) {
          name = name.slice(1, -1).replace(/\\"/g, '"');
        }
        return {
          name: decodeRfc2047Header(name).trim(),
          address: angleMatch[2].trim(),
        };
      }
      return { name: '', address: decodeRfc2047Header(entry).trim() };
    })
    .filter((a) => a.address.length > 0 || a.name.length > 0);
}

function decodeTransferBody(bodyBytes: Uint8Array, encoding: string): Uint8Array {
  const enc = encoding.trim().toLowerCase();
  if (enc === 'base64') {
    const clean = Buffer.from(bodyBytes).toString('ascii').replace(/[^A-Za-z0-9+/=]/g, '');
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  if (enc === 'quoted-printable') {
    const raw = Buffer.from(bodyBytes).toString('latin1');
    return decodeQuotedPrintableBytes(raw, false);
  }
  return bodyBytes;
}

function splitMultipartBody(bodyBytes: Uint8Array, boundary: string): Uint8Array[] {
  const rawStr = Buffer.from(bodyBytes).toString('latin1');
  const delim = `--${boundary}`;
  const parts: Uint8Array[] = [];

  let pos = rawStr.indexOf(delim);
  while (pos !== -1) {
    let start = pos + delim.length;
    if (rawStr.startsWith('--', start)) break; // Closing boundary
    if (rawStr[start] === '\r' && rawStr[start + 1] === '\n') start += 2;
    else if (rawStr[start] === '\n') start += 1;

    const next = rawStr.indexOf(`\n${delim}`, start);
    if (next === -1) break;
    let end = next;
    if (end > start && rawStr[end - 1] === '\r') end -= 1;

    parts.push(bodyBytes.subarray(start, end));
    pos = next + 1;
  }

  return parts;
}

interface WalkAccumulator {
  textParts: string[];
  htmlParts: string[];
  attachments: ParsedEmailAttachment[];
  inlineCidMap: Map<string, { mimeType: string; content: Uint8Array }>;
}

function walkMimeEntity(rawBytes: Uint8Array, depth: number, acc: WalkAccumulator): void {
  if (depth > MAX_MIME_DEPTH) return;
  const { headerText, bodyBytes } = splitHeaderAndBody(rawBytes);
  const headers = parseHeaders(headerText);

  const ctHeader = headers.get('content-type')?.[0] ?? 'text/plain; charset=utf-8';
  const ct = parseHeaderParams(ctHeader);
  const mimeType = ct.value || 'text/plain';
  const cte = headers.get('content-transfer-encoding')?.[0] ?? '7bit';
  const cdHeader = headers.get('content-disposition')?.[0] ?? '';
  const cd = cdHeader ? parseHeaderParams(cdHeader) : { value: '', params: {} as Record<string, string> };
  const rawCid = headers.get('content-id')?.[0]?.trim();
  const contentId = rawCid ? rawCid.replace(/^<|>$/g, '') : undefined;

  if (mimeType.startsWith('multipart/') && ct.params.boundary) {
    const subParts = splitMultipartBody(bodyBytes, ct.params.boundary);
    for (const part of subParts) {
      walkMimeEntity(part, depth + 1, acc);
    }
    return;
  }

  const decodedBytes = decodeTransferBody(bodyBytes, cte);
  const filename = cd.params.filename || ct.params.name;
  const isAttachment = cd.value === 'attachment' || (Boolean(filename) && mimeType !== 'text/plain' && mimeType !== 'text/html');

  if (!isAttachment && mimeType === 'text/html') {
    acc.htmlParts.push(decodeBytesWithCharset(decodedBytes, ct.params.charset));
    return;
  }
  if (!isAttachment && mimeType === 'text/plain') {
    acc.textParts.push(decodeBytesWithCharset(decodedBytes, ct.params.charset));
    return;
  }

  if (contentId && SAFE_INLINE_IMAGE_MIMES.has(mimeType) && decodedBytes.byteLength <= MAX_INLINE_IMAGE_BYTES) {
    acc.inlineCidMap.set(contentId, { mimeType, content: decodedBytes });
  }

  acc.attachments.push({
    filename: filename || (contentId ? `${contentId}` : 'attachment.bin'),
    mimeType,
    contentId,
    disposition: cd.value === 'inline' || Boolean(contentId) ? 'inline' : 'attachment',
    content: decodedBytes,
  });
}

/**
 * Pure RFC 5322 / MIME `.eml` parser replacing `postal-mime`.
 * Handles RFC 2047 headers, RFC 2231 filenames, nested multipart, Base64/QP with full charset decoding,
 * and safe offline `cid:` inline image resolution.
 */
export function parseEmlBytes(bytes: Uint8Array): ParsedEmlMessage {
  const { headerText } = splitHeaderAndBody(bytes);
  const headers = parseHeaders(headerText);

  const fromList = parseAddressList(headers.get('from')?.[0]);
  const to = parseAddressList(headers.get('to')?.join(', '));
  const cc = parseAddressList(headers.get('cc')?.join(', '));
  const rawSubject = headers.get('subject')?.[0] ?? '';
  const subject = decodeRfc2047Header(rawSubject).trim() || '(No subject)';
  const date = decodeRfc2047Header(headers.get('date')?.[0] ?? '').trim();

  const acc: WalkAccumulator = {
    textParts: [],
    htmlParts: [],
    attachments: [],
    inlineCidMap: new Map(),
  };

  walkMimeEntity(bytes, 0, acc);

  let html = acc.htmlParts.join('\n');
  if (html && acc.inlineCidMap.size > 0) {
    html = html.replace(/src\s*=\s*(["'])cid:([^"']+)\1/gi, (full, quote: string, cid: string) => {
      const found = acc.inlineCidMap.get(cid.trim());
      if (!found) return full;
      const b64 = Buffer.from(found.content).toString('base64');
      return `src=${quote}data:${found.mimeType};base64,${b64}${quote}`;
    });
  }

  return {
    subject,
    from: fromList[0],
    to,
    cc,
    date,
    text: acc.textParts.join('\n\n'),
    html,
    attachments: acc.attachments,
    inlineCidMap: acc.inlineCidMap,
  };
}
