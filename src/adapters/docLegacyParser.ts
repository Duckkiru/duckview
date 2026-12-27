// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import iconv from 'iconv-lite';
import { CfbReader, isCfbHeader } from '../core/cfbReader';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { WordPayload } from '../core/protocol';
import { sanitizeUntrustedHtml } from '../core/sanitizer';

/**
 * Native OLE2 Word 97–2003 (.doc) FIB + Clx Piece Table parser.
 * Reads exact Unicode (UTF-16LE) and compressed ANSI (CP1252/CP1258) text pieces
 * from `WordDocument` + `0Table`/`1Table` streams without executing macros.
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanWordControlChars(raw: string): string {
  // Word binary control chars:
  // \x0D = paragraph end, \x07 = table cell/row mark, \x0B = line break,
  // \x0C = page break, \x13..\x15 = field begin/sep/end
  let out = '';
  let inFieldCode = false;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x13) {
      inFieldCode = true;
      continue;
    }
    if (code === 0x14) {
      inFieldCode = false; // Field display result begins
      continue;
    }
    if (code === 0x15) {
      inFieldCode = false;
      continue;
    }
    if (inFieldCode) continue;

    if (code === 0x0d || code === 0x0c) {
      out += '\n';
    } else if (code === 0x0b) {
      out += '\n';
    } else if (code === 0x07) {
      out += '\t';
    } else if (code === 0x09) {
      out += '\t';
    } else if (code >= 0x20 || code === 0x0a) {
      // Skip Word private graphic/footnote placeholders (0x01, 0x02, 0x08, etc.)
      out += raw[i];
    }
  }
  return out;
}

export function extractDocTextViaPieceTable(bytes: Uint8Array): { paragraphs: string[]; method: 'piece-table' | 'fallback' } {
  const cfb = new CfbReader(bytes);
  const wordDoc = cfb.getStream('WordDocument');
  if (!wordDoc || wordDoc.byteLength < 0x200) {
    throw new Error('OLE2 container does not contain a valid WordDocument stream.');
  }

  const dv = new DataView(wordDoc.buffer, wordDoc.byteOffset, wordDoc.byteLength);
  const wIdent = dv.getUint16(0x00, true);
  if (wIdent !== 0xa5ec && wIdent !== 0xa5dc) {
    throw new Error(`Unexpected Word FIB signature: 0x${wIdent.toString(16)}`);
  }

  const flagsA = dv.getUint16(0x0a, true);
  const isEncrypted = (flagsA & 0x0100) !== 0;
  if (isEncrypted) {
    throw new Error('This legacy .doc file is password-encrypted and cannot be read without decryption.');
  }

  const use1Table = (flagsA & 0x0200) !== 0;
  const tableStream = cfb.getStream(use1Table ? '1Table' : '0Table') ?? cfb.getStream(use1Table ? '0Table' : '1Table');

  // FibRgLw97 ccpText (main document character count) is at offset 0x4C in Word 97–2003 FIB
  const ccpText = dv.getUint32(0x4c, true);
  // FibRgFcLcb97: fcClx is at 0x01A2, lcbClx is at 0x01A6
  const fcClx = dv.getUint32(0x01a2, true);
  const lcbClx = dv.getUint32(0x01a6, true);

  if (tableStream && lcbClx > 0 && fcClx + lcbClx <= tableStream.byteLength) {
    const clx = tableStream.subarray(fcClx, fcClx + lcbClx);
    const clxDv = new DataView(clx.buffer, clx.byteOffset, clx.byteLength);
    let pos = 0;

    // Skip optional Prc entries (clxt === 0x01)
    while (pos < clx.byteLength && clx[pos] === 0x01) {
      if (pos + 3 > clx.byteLength) break;
      const cbGrpprl = clxDv.getUint16(pos + 1, true);
      pos += 3 + cbGrpprl;
    }

    // Pcdt entry (clxt === 0x02)
    if (pos + 5 <= clx.byteLength && clx[pos] === 0x02) {
      const lcbPlcPcd = clxDv.getUint32(pos + 1, true);
      const plcStart = pos + 5;
      if (plcStart + lcbPlcPcd <= clx.byteLength && lcbPlcPcd >= 12) {
        // PlcPcd has (n + 1) CP uint32s followed by n 8-byte PCDs: 4*(n+1) + 8*n = lcb => n = (lcb - 4) / 12
        const n = Math.floor((lcbPlcPcd - 4) / 12);
        const pcdTableStart = plcStart + (n + 1) * 4;
        let fullText = '';

        for (let i = 0; i < n; i++) {
          const cpStart = clxDv.getUint32(plcStart + i * 4, true);
          const cpEnd = clxDv.getUint32(plcStart + (i + 1) * 4, true);
          if (cpEnd <= cpStart) continue;
          if (ccpText > 0 && cpStart >= ccpText) break;

          const effectiveEnd = ccpText > 0 ? Math.min(cpEnd, ccpText) : cpEnd;
          const charCount = effectiveEnd - cpStart;
          const pcdOff = pcdTableStart + i * 8;
          if (pcdOff + 8 > clx.byteLength) break;

          const fcCompressed = clxDv.getUint32(pcdOff + 2, true);
          const isCompressedAnsi = (fcCompressed & 0x40000000) !== 0;
          const rawFc = fcCompressed & 0x3fffffff;

          if (isCompressedAnsi) {
            const byteOffset = rawFc >>> 1;
            const byteLen = Math.min(charCount, Math.max(0, wordDoc.byteLength - byteOffset));
            if (byteOffset < wordDoc.byteLength && byteLen > 0) {
              const slice = wordDoc.subarray(byteOffset, byteOffset + byteLen);
              fullText += iconv.decode(Buffer.from(slice), 'win1252');
            }
          } else {
            const byteOffset = rawFc;
            const byteLen = Math.min(charCount * 2, Math.max(0, wordDoc.byteLength - byteOffset));
            if (byteOffset < wordDoc.byteLength && byteLen >= 2) {
              const evenLen = byteLen - (byteLen % 2);
              fullText += Buffer.from(wordDoc.buffer, wordDoc.byteOffset + byteOffset, evenLen).toString('utf16le');
            }
          }

          if (fullText.length > 10_000_000) break; // Safety cap
        }

        const cleaned = cleanWordControlChars(fullText);
        const paragraphs = cleaned
          .split(/\n+/)
          .map((p) => p.replace(/\t+/g, '  |  ').trim())
          .filter(Boolean);

        if (paragraphs.length > 0) {
          return { paragraphs, method: 'piece-table' };
        }
      }
    }
  }

  // Fallback for Word 6.0/95 or malformed FIB: extract clean Unicode/ASCII runs from WordDocument stream
  const fallbackRuns = Buffer.from(wordDoc)
    .toString('latin1')
    .match(/[\x20-\x7E]{12,}/g) ?? [];
  const filtered = fallbackRuns
    .filter((r) => !/^(Root Entry|WordDocument|1Table|0Table|SummaryInformation|Microsoft)/i.test(r))
    .slice(0, 300);
  return { paragraphs: filtered, method: 'fallback' };
}

export function parseLegacyDocToPayload(
  bytes: Uint8Array,
  fileName: string,
  sha256Short?: string,
): WordPayload {
  if (!isCfbHeader(bytes)) {
    // Some portals export RTF or HTML renamed to .doc!
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 256))).toString('utf8').trimStart();
    if (/<(?:html|body|p|table|div)\b/i.test(head)) {
      const htmlRaw = Buffer.from(bytes).toString('utf8');
      const san = sanitizeUntrustedHtml(htmlRaw, { allowRemoteResources: false });
      return {
        kind: 'word',
        sanitizedHtml: san.html,
        hasRemoteResources: san.blockedRemoteUrls.length > 0,
        remoteUrlsBlocked: san.blockedRemoteUrls,
        warnings: ['This .doc file is an HTML document saved with .doc extension.'],
        markdownExport: buildSafeMarkdownExport({
          fileName,
          format: 'doc-html',
          sha256Short,
          bodyMarkdown: escapeUntrustedMarkdownText(san.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()),
        }),
      };
    }
    throw new Error('Unrecognized legacy .doc format.');
  }

  const { paragraphs, method } = extractDocTextViaPieceTable(bytes);
  const html =
    paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n') || '<p><em>(Empty .doc document)</em></p>';
  const warnings =
    method === 'piece-table'
      ? ['Legacy Word 97–2003 (.doc) parsed natively via FIB Piece Table. Saving edits will export to modern .docx.']
      : ['Legacy .doc used fallback text extraction (FIB Piece Table unavailable).'];

  return {
    kind: 'word',
    sanitizedHtml: html,
    hasRemoteResources: false,
    remoteUrlsBlocked: [],
    warnings,
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'doc-biff',
      sha256Short,
      bodyMarkdown: escapeUntrustedMarkdownText(paragraphs.join('\n\n')),
    }),
  };
}
