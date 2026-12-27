import { describe, expect, it } from 'vitest';
import { CfbFormatError, CfbReader } from '../../src/core/cfbReader';
import { parseXlsWorkbook } from '../../src/adapters/xlsBiff8Parser';

function biffRec(opcode: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, opcode, true);
  dv.setUint16(2, payload.byteLength, true);
  out.set(payload, 4);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

/**
 * Builds a minimal valid OLE2 CFB container holding a single "Workbook" stream (>= 4096 B so it uses regular FAT).
 */
function wrapInValidCfb(workbookStream: Uint8Array): Uint8Array {
  const sectorSize = 512;
  const paddedLen = Math.max(4096, Math.ceil(workbookStream.byteLength / sectorSize) * sectorSize);
  const wbSectors = paddedLen / sectorSize;

  // Layout:
  // Sector 0: FAT
  // Sector 1: Directory
  // Sector 2..(2 + wbSectors - 1): Workbook stream
  const totalSectors = 2 + wbSectors;
  const buf = new Uint8Array((1 + totalSectors) * sectorSize);
  const dv = new DataView(buf.buffer);

  // Header
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  sig.forEach((b, i) => (buf[i] = b));
  dv.setUint16(0x18, 0x003e, true); // minor ver
  dv.setUint16(0x1a, 0x0003, true); // major ver 3
  dv.setUint16(0x1c, 0xfffe, true); // little endian
  dv.setUint16(0x1e, 9, true); // 512 B sector shift
  dv.setUint16(0x20, 6, true); // 64 B mini shift
  dv.setUint32(0x2c, 1, true); // 1 FAT sector
  dv.setUint32(0x30, 1, true); // first dir sector = 1
  dv.setUint32(0x38, 4096, true); // mini cutoff
  dv.setUint32(0x3c, 0xfffffffe, true); // no minifat
  dv.setUint32(0x40, 0, true);
  dv.setUint32(0x44, 0xfffffffe, true); // no difat
  dv.setUint32(0x48, 0, true);
  // DIFAT[0] = sector 0 (FAT), rest FREESECT
  dv.setUint32(0x4c, 0, true);
  for (let i = 1; i < 109; i++) dv.setUint32(0x4c + i * 4, 0xffffffff, true);

  // Sector 0: FAT
  const fatOff = sectorSize;
  for (let i = 0; i < 128; i++) dv.setUint32(fatOff + i * 4, 0xffffffff, true);
  dv.setUint32(fatOff + 0 * 4, 0xfffffffd, true); // FATSECT
  dv.setUint32(fatOff + 1 * 4, 0xfffffffe, true); // Dir ENDOFCHAIN
  for (let s = 0; s < wbSectors; s++) {
    const sid = 2 + s;
    dv.setUint32(fatOff + sid * 4, s === wbSectors - 1 ? 0xfffffffe : sid + 1, true);
  }

  // Sector 1: Directory (Entry 0 = Root Entry, Entry 1 = Workbook)
  const dirOff = 2 * sectorSize;
  const writeDirName = (entryOff: number, name: string, objType: number, startSec: number, size: number) => {
    for (let i = 0; i < name.length; i++) {
      dv.setUint16(entryOff + i * 2, name.charCodeAt(i), true);
    }
    dv.setUint16(entryOff + name.length * 2, 0, true);
    dv.setUint16(entryOff + 0x40, (name.length + 1) * 2, true);
    dv.setUint8(entryOff + 0x42, objType);
    dv.setUint32(entryOff + 0x74, startSec, true);
    dv.setUint32(entryOff + 0x78, size, true);
  };
  writeDirName(dirOff, 'Root Entry', 5, 0xfffffffe, 0);
  writeDirName(dirOff + 128, 'Workbook', 2, 2, workbookStream.byteLength);

  // Sector 2+: Workbook stream bytes
  buf.set(workbookStream, 3 * sectorSize);
  return buf;
}

describe('Native OLE2 CFB & BIFF8 .xls Parser', () => {
  it('parses BIFF8 .xls with Vietnamese UTF-16LE SST split across CONTINUE, MULRK, NUMBER, and FORMULA+STRING', () => {
    const bofGlobal = biffRec(0x0809, new Uint8Array([0x00, 0x06, 0x05, 0x00])); // BIFF8 workbook global
    const codepage = biffRec(0x0042, new Uint8Array([0xb0, 0x04])); // 1200 UTF-16

    // Build SST with 2 strings:
    // String 0: "Phường Bắc Giang" (UTF-16LE, split across SST + CONTINUE!)
    // String 1: "Thành phố Bắc Ninh" (UTF-16LE)
    const str0Full = 'Phường Bắc Giang';
    const str0PartA = str0Full.slice(0, 6); // "Phường"
    const str0PartB = str0Full.slice(6); // " Bắc Giang"
    const str1 = 'Thành phố Bắc Ninh';

    const sstHeader = new Uint8Array(8);
    new DataView(sstHeader.buffer).setUint32(0, 2, true);
    new DataView(sstHeader.buffer).setUint32(4, 2, true);

    const s0Head = new Uint8Array(3);
    new DataView(s0Head.buffer).setUint16(0, str0Full.length, true);
    s0Head[2] = 0x01; // UTF-16LE
    const s0BytesA = new Uint8Array(Buffer.from(str0PartA, 'utf16le'));

    const sstRec = biffRec(0x00fc, concatBytes([sstHeader, s0Head, s0BytesA]));

    // CONTINUE record starts with 1-byte grbit flag (0x01 = UTF-16LE) for remainder of str0, then str1!
    const s0BytesB = new Uint8Array(Buffer.from(str0PartB, 'utf16le'));
    const s1Head = new Uint8Array(3);
    new DataView(s1Head.buffer).setUint16(0, str1.length, true);
    s1Head[2] = 0x01;
    const s1Bytes = new Uint8Array(Buffer.from(str1, 'utf16le'));
    const contRec = biffRec(0x003c, concatBytes([new Uint8Array([0x01]), s0BytesB, s1Head, s1Bytes]));

    const eofRec = biffRec(0x000a, new Uint8Array(0));

    // Sheet name "Bắc Ninh" (UTF-16LE)
    const sheetNameBytes = new Uint8Array(Buffer.from('Bắc Ninh', 'utf16le'));
    const bsPayload = new Uint8Array(8 + sheetNameBytes.byteLength);
    bsPayload[4] = 0; // visible
    bsPayload[5] = 0; // worksheet
    bsPayload[6] = 'Bắc Ninh'.length;
    bsPayload[7] = 0x01; // UTF-16LE
    bsPayload.set(sheetNameBytes, 8);

    // Pre-calculate sheet BOF offset after global substream
    const dummyBs = biffRec(0x0085, bsPayload);
    const sheetBofOffset =
      bofGlobal.byteLength + codepage.byteLength + dummyBs.byteLength + sstRec.byteLength + contRec.byteLength + eofRec.byteLength;
    new DataView(bsPayload.buffer).setUint32(0, sheetBofOffset, true);
    const boundSheet = biffRec(0x0085, bsPayload);

    // Worksheet substream
    const bofSheet = biffRec(0x0809, new Uint8Array([0x00, 0x06, 0x10, 0x00]));

    // Row 0, Col 0: LABELSST -> sst[1] ("Thành phố Bắc Ninh")
    const lbl0 = new Uint8Array(10);
    new DataView(lbl0.buffer).setUint16(0, 0, true);
    new DataView(lbl0.buffer).setUint16(2, 0, true);
    new DataView(lbl0.buffer).setUint32(6, 1, true);

    // Row 1, Col 0: LABELSST -> sst[0] ("Phường Bắc Giang")
    const lbl1 = new Uint8Array(10);
    new DataView(lbl1.buffer).setUint16(0, 1, true);
    new DataView(lbl1.buffer).setUint16(2, 0, true);
    new DataView(lbl1.buffer).setUint32(6, 0, true);

    // Row 1, Col 1..2: MULRK -> int 775 and int 24
    const mulrk = new Uint8Array(4 + 2 * 6 + 2);
    const mdv = new DataView(mulrk.buffer);
    mdv.setUint16(0, 1, true); // row 1
    mdv.setUint16(2, 1, true); // colFirst 1
    mdv.setUint32(4 + 2, (775 << 2) | 0x02, true); // RK int 775
    mdv.setUint32(4 + 6 + 2, (24 << 2) | 0x02, true); // RK int 24
    mdv.setUint16(mulrk.byteLength - 2, 2, true); // colLast 2

    // Row 1, Col 3: FORMULA (cached string) + STRING ("OK")
    const formula = new Uint8Array(14);
    const fdv = new DataView(formula.buffer);
    fdv.setUint16(0, 1, true);
    fdv.setUint16(2, 3, true);
    fdv.setUint8(6, 0x00); // string result follows
    fdv.setUint16(12, 0xffff, true);
    const strRes = biffRec(0x0207, new Uint8Array([2, 0, 0x00, 0x4f, 0x4b])); // "OK"

    const wbStream = concatBytes([
      bofGlobal,
      codepage,
      boundSheet,
      sstRec,
      contRec,
      eofRec,
      bofSheet,
      biffRec(0x00fd, lbl0),
      biffRec(0x00fd, lbl1),
      biffRec(0x00bd, mulrk),
      biffRec(0x0006, formula),
      strRes,
      eofRec,
    ]);

    const cfbBytes = wrapInValidCfb(wbStream);
    const parsed = parseXlsWorkbook(cfbBytes);

    expect(parsed.sheets).toHaveLength(1);
    expect(parsed.sheets[0].name).toBe('Bắc Ninh');
    expect(parsed.sheets[0].rows[0][0].value).toBe('Thành phố Bắc Ninh');
    expect(parsed.sheets[0].rows[1][0].value).toBe('Phường Bắc Giang');
    expect(parsed.sheets[0].rows[1][1].value).toBe('775');
    expect(parsed.sheets[0].rows[1][2].value).toBe('24');
    expect(parsed.sheets[0].rows[1][3].value).toBe('OK');
  });

  it('parses HTML table disguised as .xls and SpreadsheetML 2003 XML .xls', () => {
    const htmlXls = Buffer.from(
      '<html><body><table><tr><th>Mã</th><th>Tên</th></tr><tr><td>01</td><td>Hà Nội</td></tr></table></body></html>',
      'utf8',
    );
    const parsedHtml = parseXlsWorkbook(new Uint8Array(htmlXls));
    expect(parsedHtml.sheets[0].rows[1][1].value).toBe('Hà Nội');

    const xmlXls = Buffer.from(
      `<?xml version="1.0"?><Workbook xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Tỉnh"><Table><Row><Cell><Data>Bắc Ninh</Data></Cell></Row></Table></Worksheet></Workbook>`,
      'utf8',
    );
    const parsedXml = parseXlsWorkbook(new Uint8Array(xmlXls));
    expect(parsedXml.sheets[0].name).toBe('Tỉnh');
    expect(parsedXml.sheets[0].rows[0][0].value).toBe('Bắc Ninh');
  });

  it('rejects cyclic FAT chain bomb inside malicious CFB container', () => {
    const good = wrapInValidCfb(new Uint8Array(4096));
    const dv = new DataView(good.buffer);
    // Corrupt FAT sector 2 -> point back to sector 2 (self-loop!)
    dv.setUint32(512 + 2 * 4, 2, true);
    const reader = new CfbReader(good);
    expect(() => reader.getStream('Workbook')).toThrow(CfbFormatError);
  });
});
