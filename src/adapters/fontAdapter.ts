// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import opentype from 'opentype.js';
import type { FontPayload } from '../core/protocol';

export function createFontPayload(params: {
  fontUri: string;
  fileName: string;
  fontBytes?: Uint8Array;
  fileSize: number;
}): FontPayload {
  const meta: Record<string, string> = {};
  const glyphs: string[] = [];
  const warnings: string[] = [];
  let familyName = params.fileName.replace(/\.(ttf|otf|woff2?|ttc)$/i, '');

  if (params.fontBytes && params.fontBytes.byteLength <= 15 * 1024 * 1024) {
    try {
      const ab = params.fontBytes.buffer.slice(
        params.fontBytes.byteOffset,
        params.fontBytes.byteOffset + params.fontBytes.byteLength,
      ) as ArrayBuffer;
      const font = opentype.parse(ab);
      familyName = font.names.fullName?.en ?? font.names.fontFamily?.en ?? familyName;
      meta['Font Family'] = font.names.fontFamily?.en ?? '—';
      meta['Subfamily'] = font.names.fontSubfamily?.en ?? '—';
      meta['Version'] = font.names.version?.en ?? '—';
      meta['Designer'] = font.names.designer?.en ?? '—';
      meta['Glyphs'] = String(font.numGlyphs);
      meta['Units / Em'] = String(font.unitsPerEm);
      if (font.names.copyright?.en) meta['Copyright'] = font.names.copyright.en.slice(0, 120);

      for (let i = 0; i < Math.min(font.numGlyphs, 220); i++) {
        const g = font.glyphs.get(i);
        if (g.unicode !== undefined && g.unicode >= 0x20 && g.unicode <= 0x1fff) {
          glyphs.push(String.fromCodePoint(g.unicode));
        }
      }
    } catch {
      // woff2 or exotic tables still load visually via CSS @font-face / FontFace API
      warnings.push('Detailed OpenType table inspection unavailable for this format; live preview uses browser FontFace.');
    }
  }

  return {
    kind: 'font',
    fontUri: params.fontUri,
    familyName,
    fileSize: params.fileSize,
    meta,
    glyphs: Array.from(new Set(glyphs)).slice(0, 140),
    warnings,
  };
}
