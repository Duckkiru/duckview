// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

export type PdfEditOperation =
  | { type: 'rotate'; pageIndex: number; deltaDegrees: 90 | -90 | 180 }
  | { type: 'delete'; pageIndex: number }
  | { type: 'move'; fromIndex: number; toIndex: number }
  | { type: 'annotate'; pageIndex: number; text: string; x?: number; y?: number };

/**
 * Applies non-destructive page-level edits (rotate, delete, reorder, text note) using `pdf-lib` (MIT, 0 CVE).
 */
export async function applyPdfOperations(
  originalPdfBytes: Uint8Array,
  operations: PdfEditOperation[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(originalPdfBytes, { ignoreEncryption: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (const op of operations) {
    const pageCount = doc.getPageCount();
    if (op.type === 'rotate') {
      if (op.pageIndex < 0 || op.pageIndex >= pageCount) continue;
      const page = doc.getPage(op.pageIndex);
      const cur = page.getRotation().angle;
      page.setRotation(degrees((cur + op.deltaDegrees + 360) % 360));
    } else if (op.type === 'delete') {
      if (pageCount <= 1 || op.pageIndex < 0 || op.pageIndex >= pageCount) continue;
      doc.removePage(op.pageIndex);
    } else if (op.type === 'move') {
      if (
        op.fromIndex < 0 ||
        op.fromIndex >= pageCount ||
        op.toIndex < 0 ||
        op.toIndex >= pageCount ||
        op.fromIndex === op.toIndex
      ) {
        continue;
      }
      const [copied] = await doc.copyPages(doc, [op.fromIndex]);
      doc.removePage(op.fromIndex);
      doc.insertPage(op.toIndex, copied);
    } else if (op.type === 'annotate') {
      if (op.pageIndex < 0 || op.pageIndex >= pageCount) continue;
      const page = doc.getPage(op.pageIndex);
      const { height } = page.getSize();
      // Standard Helvetica supports WinAnsi; strip unsupported control chars safely
      const safeText = op.text.replace(/[^\x20-\xFF]/g, '?').slice(0, 500);
      page.drawText(safeText, {
        x: op.x ?? 36,
        y: op.y ?? Math.max(24, height - 42),
        size: 12,
        font,
        color: rgb(0.85, 0.1, 0.1),
      });
    }
  }

  return doc.save();
}

export async function extractPdfPages(
  originalPdfBytes: Uint8Array,
  pageIndices: number[],
): Promise<Uint8Array> {
  const src = await PDFDocument.load(originalPdfBytes, { ignoreEncryption: false });
  const out = await PDFDocument.create();
  const valid = pageIndices.filter((i) => i >= 0 && i < src.getPageCount());
  if (valid.length === 0) {
    throw new Error('No valid page indices selected for extraction.');
  }
  const copied = await out.copyPages(src, valid);
  for (const p of copied) out.addPage(p);
  return out.save();
}
