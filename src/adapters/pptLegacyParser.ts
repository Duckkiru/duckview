// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import iconv from 'iconv-lite';
import { CfbReader, isCfbHeader } from '../core/cfbReader';
import { buildSafeMarkdownExport, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { PresentationPayload, PresentationSlide } from '../core/protocol';

/**
 * Native OLE2 PowerPoint 97–2003 (.ppt) record parser.
 * Walks `PowerPoint Document` stream records (TextCharsAtom 0x0FA0 UTF-16LE,
 * TextBytesAtom 0x0FA8 ANSI, SlidePersistAtom 0x03F3, Slide 0x03EE, Notes 0x03F0)
 * and extracts embedded PNG/JPEG pictures from the `Pictures` stream.
 */

const RT_SLIDE = 0x03ee;
const RT_NOTES = 0x03f0;
const RT_SLIDE_PERSIST_ATOM = 0x03f3;
const RT_TEXT_CHARS_ATOM = 0x0fa0;
const RT_TEXT_BYTES_ATOM = 0x0fa8;
const RT_CSTRING = 0x0fba;
const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0;

function extractPicturesFromStream(picStream: Uint8Array | null): Array<{ dataUri: string; alt: string }> {
  if (!picStream || picStream.byteLength < 25) return [];
  const dv = new DataView(picStream.buffer, picStream.byteOffset, picStream.byteLength);
  const images: Array<{ dataUri: string; alt: string }> = [];
  let pos = 0;

  while (pos + 8 <= picStream.byteLength && images.length < 30) {
    const verInst = dv.getUint16(pos, true);
    const recType = dv.getUint16(pos + 2, true);
    const recLen = dv.getUint32(pos + 4, true);
    const payloadStart = pos + 8;
    const payloadEnd = Math.min(picStream.byteLength, payloadStart + recLen);

    // OfficeArt BLIP record types: 0xF01D (JPEG), 0xF01E (PNG), 0xF01F (DIB/BMP)
    if ((recType === 0xf01d || recType === 0xf01e) && recLen > 17 && recLen <= 4 * 1024 * 1024) {
      const recInstance = verInst >>> 4;
      // 1-UID (16 bytes + 1 byte tag = 17) vs 2-UID (32 + 1 = 33)
      const isDoubleUid = recInstance === 0x46b || recInstance === 0x6e1;
      const headerSkip = isDoubleUid ? 33 : 17;
      const imgStart = payloadStart + headerSkip;
      if (imgStart < payloadEnd) {
        const imgBytes = picStream.subarray(imgStart, payloadEnd);
        const mime = recType === 0xf01e ? 'image/png' : 'image/jpeg';
        images.push({
          dataUri: `data:${mime};base64,${Buffer.from(imgBytes).toString('base64')}`,
          alt: `ppt-image-${images.length + 1}`,
        });
      }
    }

    if (recLen === 0) break;
    pos = payloadEnd;
  }

  return images;
}

export function parseLegacyPptToPayload(
  bytes: Uint8Array,
  fileName: string,
  libreOfficeAvailable: boolean,
  sha256Short?: string,
): PresentationPayload {
  if (!isCfbHeader(bytes)) {
    throw new Error('File is not a valid OLE2 PowerPoint 97–2003 (.ppt) container.');
  }

  const cfb = new CfbReader(bytes);
  const pptStream = cfb.getStream('PowerPoint Document');
  if (!pptStream || pptStream.byteLength < 8) {
    throw new Error('OLE2 container does not contain a "PowerPoint Document" stream.');
  }

  const dv = new DataView(pptStream.buffer, pptStream.byteOffset, pptStream.byteLength);
  const slideBuckets: Array<{ texts: string[]; notes: string[] }> = [];
  let currentBucket: { texts: string[]; notes: string[] } | null = null;
  let inNotes = false;

  const ensureBucket = () => {
    if (!currentBucket) {
      currentBucket = { texts: [], notes: [] };
      slideBuckets.push(currentBucket);
    }
    return currentBucket;
  };

  const walk = (start: number, end: number, depth: number) => {
    if (depth > 32) return; // Anti-recursion guard
    let pos = start;

    while (pos + 8 <= end) {
      const verInst = dv.getUint16(pos, true);
      const recVer = verInst & 0x0f;
      const recType = dv.getUint16(pos + 2, true);
      const recLen = dv.getUint32(pos + 4, true);
      const bodyStart = pos + 8;
      const bodyEnd = Math.min(end, bodyStart + recLen);

      if (recVer === 0x0f) {
        // Container record
        const prevInNotes = inNotes;
        if (recType === RT_SLIDE) {
          inNotes = false;
          currentBucket = { texts: [], notes: [] };
          slideBuckets.push(currentBucket);
        } else if (recType === RT_NOTES) {
          inNotes = true;
        } else if (recType === RT_SLIDE_LIST_WITH_TEXT) {
          inNotes = false;
        }
        walk(bodyStart, bodyEnd, depth + 1);
        inNotes = prevInNotes;
      } else {
        // Atom record
        if (recType === RT_SLIDE_PERSIST_ATOM) {
          currentBucket = { texts: [], notes: [] };
          slideBuckets.push(currentBucket);
        } else if (recType === RT_TEXT_CHARS_ATOM || recType === RT_CSTRING) {
          const evenLen = (bodyEnd - bodyStart) - ((bodyEnd - bodyStart) % 2);
          if (evenLen >= 2) {
            const raw = Buffer.from(pptStream.buffer, pptStream.byteOffset + bodyStart, evenLen).toString('utf16le');
            const lines = raw
              .replaceAll('\u000b', '\n')
              .split(/[\r\n]+/)
              .map((l) => l.trim())
              .filter(Boolean);
            const bucket = ensureBucket();
            if (inNotes) bucket.notes.push(...lines);
            else bucket.texts.push(...lines);
          }
        } else if (recType === RT_TEXT_BYTES_ATOM) {
          if (bodyEnd > bodyStart) {
            const slice = pptStream.subarray(bodyStart, bodyEnd);
            const raw = iconv.decode(Buffer.from(slice), 'win1252');
            const lines = raw
              .replaceAll('\u000b', '\n')
              .split(/[\r\n]+/)
              .map((l) => l.trim())
              .filter(Boolean);
            const bucket = ensureBucket();
            if (inNotes) bucket.notes.push(...lines);
            else bucket.texts.push(...lines);
          }
        }
      }

      if (bodyEnd <= pos) break;
      pos = bodyEnd;
    }
  };

  walk(0, pptStream.byteLength, 0);

  // Deduplicate empty buckets & attach extracted pictures on first slide or distributed cleanly
  const nonEmpty = slideBuckets.filter((b) => b.texts.length > 0 || b.notes.length > 0);
  const pictures = extractPicturesFromStream(cfb.getStream('Pictures'));

  const slides: PresentationSlide[] = nonEmpty.map((b, idx) => ({
    index: idx + 1,
    title: b.texts[0] ?? `Slide ${idx + 1}`,
    texts: b.texts.slice(1),
    notes: b.notes.join('\n'),
    images: idx === 0 ? pictures.slice(0, 8) : [],
  }));

  if (slides.length === 0 && pictures.length > 0) {
    slides.push({
      index: 1,
      title: 'Embedded Pictures',
      texts: [],
      notes: '',
      images: pictures,
    });
  }

  return {
    kind: 'presentation',
    slides,
    libreOfficeAvailable,
    warnings: [
      'Legacy PowerPoint 97–2003 (.ppt) parsed natively offline. Saving edits exports to modern .pptx.',
    ],
    markdownExport: buildSafeMarkdownExport({
      fileName,
      format: 'ppt-legacy',
      sha256Short,
      bodyMarkdown: slides
        .map(
          (s) =>
            `## Slide ${s.index}: ${escapeUntrustedMarkdownText(s.title)}\n` +
            s.texts.map((t) => `- ${escapeUntrustedMarkdownText(t)}`).join('\n') +
            (s.notes ? `\n\n> **Notes:** ${escapeUntrustedMarkdownText(s.notes)}` : ''),
        )
        .join('\n\n'),
    }),
  };
}
