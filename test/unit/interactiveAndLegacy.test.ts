import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { parseLegacyDocToPayload } from '../../src/adapters/docLegacyParser';
import { applyPdfOperations, extractPdfPages } from '../../src/adapters/pdfEditAdapter';
import { parseLegacyPptToPayload } from '../../src/adapters/pptLegacyParser';
import { parsePptxToPayload } from '../../src/adapters/presentationAdapter';
import { parseXlsxWorkbook } from '../../src/adapters/spreadsheetAdapter';
import { applySpreadsheetMutation } from '../../src/adapters/spreadsheetMutations';
import { createSqlitePayload } from '../../src/adapters/sqliteAdapter';
import { parseZipListingToPayload } from '../../src/adapters/svgAndTextAdapter';
import { parseDocxToPayload, parseRtfToPayload } from '../../src/adapters/wordAdapter';
import { parseXlsbWorkbook } from '../../src/adapters/xlsbParser';
import { applyHexPatchesInPlace, atomicWriteBytes } from '../../src/core/atomicWriter';
import {
  applyZipMutations,
  serializeHtmlToDocx,
  serializeHtmlToRtf,
  serializeSheetToDelimited,
  serializeSlidesToPptx,
  serializeWorkbookToXlsx,
} from '../../src/core/serializers';

/** Builds a valid OLE2 CFB container with arbitrary named streams (>= 4096 B each in regular FAT). */
function buildMultiStreamCfb(streams: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const sectorSize = 512;
  const streamMeta = streams.map((s) => {
    const sectors = Math.max(8, Math.ceil(s.data.byteLength / sectorSize)); // >= 4096 B
    return { ...s, sectors, startSector: 0 };
  });

  // Sector 0: FAT, Sector 1: Directory, Sector 2+: Streams
  let nextSec = 2;
  for (const m of streamMeta) {
    m.startSector = nextSec;
    nextSec += m.sectors;
  }

  const totalSectors = nextSec;
  const buf = new Uint8Array((1 + totalSectors) * sectorSize);
  const dv = new DataView(buf.buffer);

  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => (buf[i] = b));
  dv.setUint16(0x18, 0x003e, true);
  dv.setUint16(0x1a, 0x0003, true);
  dv.setUint16(0x1c, 0xfffe, true);
  dv.setUint16(0x1e, 9, true);
  dv.setUint16(0x20, 6, true);
  dv.setUint32(0x2c, 1, true);
  dv.setUint32(0x30, 1, true);
  dv.setUint32(0x38, 4096, true);
  dv.setUint32(0x3c, 0xfffffffe, true);
  dv.setUint32(0x44, 0xfffffffe, true);
  dv.setUint32(0x4c, 0, true);
  for (let i = 1; i < 109; i++) dv.setUint32(0x4c + i * 4, 0xffffffff, true);

  // FAT sector 0
  const fatOff = sectorSize;
  for (let i = 0; i < 128; i++) dv.setUint32(fatOff + i * 4, 0xffffffff, true);
  dv.setUint32(fatOff + 0 * 4, 0xfffffffd, true);
  dv.setUint32(fatOff + 1 * 4, 0xfffffffe, true);
  for (const m of streamMeta) {
    for (let s = 0; s < m.sectors; s++) {
      const sid = m.startSector + s;
      dv.setUint32(fatOff + sid * 4, s === m.sectors - 1 ? 0xfffffffe : sid + 1, true);
    }
  }

  // Directory sector 1
  const dirOff = 2 * sectorSize;
  const writeEntry = (idx: number, name: string, type: number, startSec: number, size: number) => {
    const off = dirOff + idx * 128;
    for (let i = 0; i < name.length; i++) dv.setUint16(off + i * 2, name.charCodeAt(i), true);
    dv.setUint16(off + name.length * 2, 0, true);
    dv.setUint16(off + 0x40, (name.length + 1) * 2, true);
    dv.setUint8(off + 0x42, type);
    dv.setUint32(off + 0x74, startSec, true);
    dv.setUint32(off + 0x78, size, true);
  };
  writeEntry(0, 'Root Entry', 5, 0xfffffffe, 0);
  streamMeta.forEach((m, i) => {
    writeEntry(i + 1, m.name, 2, m.startSector, m.data.byteLength);
    buf.set(m.data, (m.startSector + 1) * sectorSize);
  });

  return buf;
}

describe('M1 Legacy Readers (.doc FIB PieceTable, .ppt Records, .xlsb BIFF12)', () => {
  it('parses legacy Word 97–2003 (.doc) with Vietnamese UTF-16LE Piece Table', () => {
    const text = 'Báo cáo Bắc Ninh\rDòng thứ hai';
    const textUtf16 = Buffer.from(text, 'utf16le');

    // WordDocument stream: 0x400 FIB header + UTF-16LE text at offset 0x400
    const wordDoc = new Uint8Array(0x1000);
    const wdv = new DataView(wordDoc.buffer);
    wdv.setUint16(0x00, 0xa5ec, true); // Word 97+ signature
    wdv.setUint16(0x0a, 0x0200, true); // fWhichTblStm = 1Table, unencrypted
    wdv.setUint32(0x4c, text.length, true); // ccpText

    // 1Table stream: Clx = [0x02][lcbPlcPcd=16][cp0=0][cp1=len][PCD(8 bytes: fc=0x400, unicode)]
    const clx = new Uint8Array(1 + 4 + 16);
    const cdv = new DataView(clx.buffer);
    clx[0] = 0x02;
    cdv.setUint32(1, 16, true);
    cdv.setUint32(5, 0, true);
    cdv.setUint32(9, text.length, true);
    cdv.setUint32(13 + 2, 0x0400, true); // fc = 0x400, bit30 = 0 => UTF-16LE

    wdv.setUint32(0x01a2, 0, true); // fcClx = 0
    wdv.setUint32(0x01a6, clx.byteLength, true); // lcbClx
    wordDoc.set(textUtf16, 0x0400);

    const table1 = new Uint8Array(0x1000);
    table1.set(clx, 0);

    const cfb = buildMultiStreamCfb([
      { name: 'WordDocument', data: wordDoc },
      { name: '1Table', data: table1 },
    ]);

    const res = parseLegacyDocToPayload(cfb, 'legacy.doc');
    expect(res.sanitizedHtml).toContain('Báo cáo Bắc Ninh');
    expect(res.sanitizedHtml).toContain('Dòng thứ hai');
  });

  it('parses legacy PowerPoint 97–2003 (.ppt) slides & notes', () => {
    const makeRec = (ver: number, type: number, body: Uint8Array) => {
      const out = new Uint8Array(8 + body.byteLength);
      const dv = new DataView(out.buffer);
      dv.setUint16(0, ver, true);
      dv.setUint16(2, type, true);
      dv.setUint32(4, body.byteLength, true);
      out.set(body, 8);
      return out;
    };

    const titleAtom = makeRec(0x00, 0x0fa0, new Uint8Array(Buffer.from('Slide Bắc Ninh\rNội dung chính', 'utf16le')));
    const slideContainer = makeRec(0x0f, 0x03ee, titleAtom);
    const notesAtom = makeRec(0x00, 0x0fa0, new Uint8Array(Buffer.from('Ghi chú PPT cũ', 'utf16le')));
    const notesContainer = makeRec(0x0f, 0x03f0, notesAtom);

    const pptStream = new Uint8Array(Math.max(4096, slideContainer.byteLength + notesContainer.byteLength));
    pptStream.set(slideContainer, 0);
    pptStream.set(notesContainer, slideContainer.byteLength);

    const cfb = buildMultiStreamCfb([{ name: 'PowerPoint Document', data: pptStream }]);
    const payload = parseLegacyPptToPayload(cfb, 'deck.ppt', false);

    expect(payload.slides).toHaveLength(1);
    expect(payload.slides[0].title).toBe('Slide Bắc Ninh');
    expect(payload.slides[0].texts[0]).toBe('Nội dung chính');
    expect(payload.slides[0].notes).toBe('Ghi chú PPT cũ');
  });

  it('parses binary .xlsb (BIFF12) workbook with UTF-16LE strings and RK numbers', () => {
    const brtRec = (id: number, data: Uint8Array) => {
      const idBytes = id < 128 ? [id] : [(id & 0x7f) | 0x80, id >> 7];
      const lenBytes: number[] = [];
      let rem = data.byteLength;
      do {
        let b = rem & 0x7f;
        rem >>>= 7;
        if (rem > 0) b |= 0x80;
        lenBytes.push(b);
      } while (rem > 0);
      const out = new Uint8Array(idBytes.length + lenBytes.length + data.byteLength);
      out.set(idBytes, 0);
      out.set(lenBytes, idBytes.length);
      out.set(data, idBytes.length + lenBytes.length);
      return out;
    };

    const xlWideStr = (s: string) => {
      const b = Buffer.from(s, 'utf16le');
      const out = new Uint8Array(4 + b.byteLength);
      new DataView(out.buffer).setUint32(0, s.length, true);
      out.set(b, 4);
      return out;
    };

    const concat = (arr: Uint8Array[]) => {
      const out = new Uint8Array(arr.reduce((a, b) => a + b.byteLength, 0));
      let p = 0;
      for (const x of arr) {
        out.set(x, p);
        p += x.byteLength;
      }
      return out;
    };

    // workbook.bin: BrtBundleSh (0x009C)
    const wbRecData = concat([new Uint8Array(8), xlWideStr('rId1'), xlWideStr('Bảng XLSB')]);
    const wbBin = brtRec(0x009c, wbRecData);

    // sharedStrings.bin: BrtSstItem (0x0013)
    const sstItem = brtRec(0x0013, concat([new Uint8Array([0]), xlWideStr('Phường Kinh Bắc')]));

    // sheet1.bin: BrtRowHdr (0) + BrtCellIsst (0x07, col 0 -> sst 0) + BrtCellRk (0x02, col 1 -> 99)
    const rowHdr = brtRec(0x0000, new Uint8Array(4));
    const cellStr = new Uint8Array(12);
    new DataView(cellStr.buffer).setUint32(0, 0, true);
    new DataView(cellStr.buffer).setUint32(8, 0, true);
    const cellRk = new Uint8Array(12);
    new DataView(cellRk.buffer).setUint32(0, 1, true);
    new DataView(cellRk.buffer).setUint32(8, (99 << 2) | 0x02, true);

    const sheetBin = concat([rowHdr, brtRec(0x0007, cellStr), brtRec(0x0002, cellRk)]);

    const xlsbBytes = zipSync({
      'xl/workbook.bin': wbBin,
      'xl/sharedStrings.bin': sstItem,
      'xl/worksheets/sheet1.bin': sheetBin,
    });

    const parsed = parseXlsbWorkbook(xlsbBytes);
    expect(parsed.sheets[0].name).toBe('Bảng XLSB');
    expect(parsed.sheets[0].rows[0][0].value).toBe('Phường Kinh Bắc');
    expect(parsed.sheets[0].rows[0][1].value).toBe('99');
  });
});

describe('M2–M4 Interactive Mutations, Serializers, PDF Edit, Atomic Save & Hex Patch', () => {
  it('applies Excel mutations and round-trips cleanly through serializeWorkbookToXlsx & CSV', () => {
    const wb = {
      sheets: [
        {
          name: 'Data',
          colCount: 2,
          rows: [
            [
              { value: 'Tên', fullLength: 3, truncated: false, type: 'string' as const },
              { value: 'Điểm', fullLength: 4, truncated: false, type: 'string' as const },
            ],
            [
              { value: 'Bình', fullLength: 4, truncated: false, type: 'string' as const },
              { value: '10', fullLength: 2, truncated: false, type: 'number' as const },
            ],
          ],
        },
      ],
      warnings: [],
    };

    applySpreadsheetMutation(wb, { op: 'insertRow', sheetIndex: 0, atRow: 2 });
    applySpreadsheetMutation(wb, { op: 'setCell', sheetIndex: 0, row: 2, col: 0, value: 'An' });
    applySpreadsheetMutation(wb, { op: 'setCell', sheetIndex: 0, row: 2, col: 1, value: '20' });
    applySpreadsheetMutation(wb, { op: 'sortCol', sheetIndex: 0, col: 0, asc: true });
    applySpreadsheetMutation(wb, { op: 'addSheet', name: 'Tổng hợp' });

    const xlsxBytes = serializeWorkbookToXlsx(wb.sheets);
    const reparsed = parseXlsxWorkbook(xlsxBytes);
    expect(reparsed.sheets).toHaveLength(2);
    expect(reparsed.sheets[0].rows[1][0].value).toBe('An');
    expect(reparsed.sheets[0].rows[2][0].value).toBe('Bình');

    const csvBytes = serializeSheetToDelimited(wb.sheets[0], ',');
    expect(Buffer.from(csvBytes).toString('utf8')).toContain('An,20');
  });

  it('round-trips Word HTML -> .docx & .rtf, PPTX slides -> .pptx, and ZIP add/rename/delete', async () => {
    const html = '<h1>Báo cáo</h1><p>Nội dung <strong>tiếng Việt</strong></p><table><tr><td>A</td><td>B</td></tr></table>';
    const docxBytes = serializeHtmlToDocx(html);
    const reparsedDocx = await parseDocxToPayload(docxBytes, 'edited.docx');
    expect(reparsedDocx.sanitizedHtml).toContain('tiếng Việt');

    const rtfBytes = serializeHtmlToRtf(html);
    const reparsedRtf = parseRtfToPayload(rtfBytes, 'edited.rtf');
    expect(reparsedRtf.sanitizedHtml).toContain('tiếng Việt');

    const pptxBytes = serializeSlidesToPptx([
      { index: 1, title: 'Tiêu đề 1', texts: ['Ý 1', 'Ý 2'], notes: 'Ghi chú slide', images: [] },
    ]);
    const reparsedPptx = parsePptxToPayload(pptxBytes, 'edited.pptx', false);
    expect(reparsedPptx.slides[0].title).toBe('Tiêu đề 1');
    expect(reparsedPptx.slides[0].notes).toBe('Ghi chú slide');

    const baseZip = zipSync({ 'a.txt': new Uint8Array(Buffer.from('hello')) });
    const mutatedZip = applyZipMutations(baseZip, [
      { type: 'add', path: 'b.txt', contentBytes: new Uint8Array(Buffer.from('world')) },
      { type: 'rename', path: 'a.txt', newPath: 'renamed.txt' },
      { type: 'delete', path: 'b.txt' },
    ]);
    const listing = parseZipListingToPayload(mutatedZip, 'mut.zip');
    expect(listing.entries.map((e) => e.path)).toEqual(['renamed.txt']);

    expect(() =>
      applyZipMutations(baseZip, [{ type: 'add', path: '../escape.txt', contentBytes: new Uint8Array([1]) }]),
    ).toThrow(/Unsafe archive path/i);
  });

  it('rotates, deletes, annotates, and extracts PDF pages via pdf-lib', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 600]);
    doc.addPage([400, 600]);
    doc.addPage([400, 600]);
    const orig = await doc.save();

    const edited = await applyPdfOperations(orig, [
      { type: 'rotate', pageIndex: 0, deltaDegrees: 90 },
      { type: 'delete', pageIndex: 1 },
      { type: 'annotate', pageIndex: 0, text: 'Reviewed OK' },
    ]);
    const reloaded = await PDFDocument.load(edited);
    expect(reloaded.getPageCount()).toBe(2);
    expect(reloaded.getPage(0).getRotation().angle).toBe(90);

    const extracted = await extractPdfPages(edited, [1]);
    const exDoc = await PDFDocument.load(extracted);
    expect(exDoc.getPageCount()).toBe(1);
  });

  it('performs atomic write with .bak backup, in-place hex patch, and SQLite 500MB cap check', async () => {
    const target = join(tmpdir(), `ufv-atomic-${randomUUID()}.bin`);
    await fs.writeFile(target, Buffer.from([0x10, 0x20, 0x30, 0x40]));

    try {
      const res = await atomicWriteBytes(
        { scheme: 'file', fsPath: target, path: target, toString: () => `file://${target}` },
        new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]),
        { createBackup: true, backupAlreadyCreated: false },
      );
      expect(res.backupPath).toBe(`${target}.bak`);
      expect(Array.from(await fs.readFile(`${target}.bak`))).toEqual([0x10, 0x20, 0x30, 0x40]);

      await applyHexPatchesInPlace(target, [{ offset: 1, byte: 0xff }], false, true);
      expect(Array.from(await fs.readFile(target))).toEqual([0xaa, 0xff, 0xcc, 0xdd]);
    } finally {
      await fs.rm(target, { force: true }).catch(() => {});
      await fs.rm(`${target}.bak`, { force: true }).catch(() => {});
    }

    const fakeHeader = new Uint8Array(100);
    fakeHeader.set(Buffer.from('SQLite format 3\0', 'ascii'), 0);
    new DataView(fakeHeader.buffer).setUint16(16, 4096, false);
    const bigSql = createSqlitePayload({ headerBytes: fakeHeader, fileSize: 600 * 1024 * 1024 });
    expect(bigSql.overWasmCap).toBe(true);
    expect(bigSql.overview).toBeUndefined();
    expect(bigSql.headerSummary).toContain('Page size: 4096 B');
  });
});
