// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import iconv from 'iconv-lite';
import { CfbReader, isCfbHeader } from '../core/cfbReader';
import { detectAndDecodeBuffer } from '../core/encodingDetector';
import type { SpreadsheetCell } from '../core/protocol';
import { parseSafeXmlBytes } from '../core/safeXmlLoader';
import {
  DEFAULT_SPREADSHEET_LIMITS,
  SpreadsheetStringBudget,
  truncateCellText,
  type SpreadsheetGuardLimits,
} from '../core/spreadsheetGuard';
import type { ParsedSheetData, ParsedWorkbook } from './spreadsheetAdapter';

interface BiffRecord {
  opcode: number;
  offset: number;
  data: Uint8Array;
}

const OP_BOF = 0x0809;
const OP_EOF = 0x000a;
const OP_DATEMODE = 0x0022;
const OP_CONTINUE = 0x003c;
const OP_CODEPAGE = 0x0042;
const OP_BOUNDSHEET = 0x0085;
const OP_XF = 0x00e0;
const OP_MERGEDCELLS = 0x00e5;
const OP_SST = 0x00fc;
const OP_LABELSST = 0x00fd;
const OP_LABEL = 0x0204;
const OP_RSTRING = 0x00d6;
const OP_NUMBER = 0x0203;
const OP_RK = 0x027e;
const OP_MULRK = 0x00bd;
const OP_BOOLERR = 0x0205;
const OP_FORMULA = 0x0006;
const OP_STRING = 0x0207;
const OP_FORMAT = 0x041e;

const BUILTIN_DATE_NUMFMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateFormatString(fmt: string): boolean {
  const cleaned = fmt.replace(/"[^"]*"/g, '').replace(/\\./g, '');
  return /[ymdhs]/i.test(cleaned) && !/[#0?%]/.test(cleaned.replace(/s\.0+/gi, ''));
}

function excelSerialToIsoString(serial: number, use1904: boolean): string {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return String(serial);
  const baseMs = use1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const wholeDays = Math.floor(serial);
  const fracDay = serial - wholeDays;
  const ms = baseMs + wholeDays * 86400000 + Math.round(fracDay * 86400000);
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  if (fracDay > 0.0001) {
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mi = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}

function codepageToIconvName(cp: number): string {
  switch (cp) {
    case 1200:
      return 'utf-16le';
    case 1258:
      return 'win1258';
    case 1251:
      return 'win1251';
    case 932:
      return 'shiftjis';
    case 936:
      return 'gbk';
    case 950:
      return 'big5';
    case 949:
      return 'euc-kr';
    case 65001:
      return 'utf-8';
    default:
      return 'win1252';
  }
}

function decodeRkNumber(rk: number): number {
  const isDiv100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let value: number;
  if (isInt) {
    // Signed 30-bit integer (arithmetic right shift preserves sign)
    value = rk >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, rk & 0xfffffffc, true);
    value = dv.getFloat64(0, true);
  }
  return isDiv100 ? value / 100 : value;
}

function decodeErrorCode(code: number): string {
  switch (code) {
    case 0x00:
      return '#NULL!';
    case 0x07:
      return '#DIV/0!';
    case 0x0f:
      return '#VALUE!';
    case 0x17:
      return '#REF!';
    case 0x1d:
      return '#NAME?';
    case 0x24:
      return '#NUM!';
    case 0x2a:
      return '#N/A';
    default:
      return `#ERR(${code})`;
  }
}

function readRecords(stream: Uint8Array, startOffset = 0): BiffRecord[] {
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const records: BiffRecord[] = [];
  let pos = startOffset;

  while (pos + 4 <= stream.byteLength) {
    const opcode = dv.getUint16(pos, true);
    const len = dv.getUint16(pos + 2, true);
    const dataStart = pos + 4;
    const dataEnd = Math.min(stream.byteLength, dataStart + len);
    records.push({
      opcode,
      offset: pos,
      data: stream.subarray(dataStart, dataEnd),
    });
    pos = dataEnd;
    if (opcode === OP_EOF) break;
  }
  return records;
}

/**
 * Parses BIFF8 Shared String Table (SST 0x00FC) across arbitrary CONTINUE (0x003C) boundaries,
 * accurately handling the 1-byte grbit continuation flag (compressed 8-bit vs UTF-16LE).
 */
function parseSstWithContinues(
  chunks: Uint8Array[],
  budget: SpreadsheetStringBudget,
): string[] {
  if (chunks.length === 0 || chunks[0].byteLength < 8) return [];

  let chunkIdx = 0;
  let pos = 0;

  const ensureBytes = (n: number): boolean => {
    while (chunkIdx < chunks.length && pos >= chunks[chunkIdx].byteLength) {
      chunkIdx++;
      pos = 0;
    }
    return chunkIdx < chunks.length && chunks[chunkIdx].byteLength - pos >= n;
  };

  const readUint8 = (): number => {
    while (chunkIdx < chunks.length && pos >= chunks[chunkIdx].byteLength) {
      chunkIdx++;
      pos = 0;
    }
    if (chunkIdx >= chunks.length) return 0;
    return chunks[chunkIdx][pos++];
  };

  const readUint16 = (): number => {
    const lo = readUint8();
    const hi = readUint8();
    return lo | (hi << 8);
  };

  const readUint32 = (): number => {
    const b0 = readUint8();
    const b1 = readUint8();
    const b2 = readUint8();
    const b3 = readUint8();
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  };

  const skipBytes = (count: number) => {
    let rem = count;
    while (rem > 0 && chunkIdx < chunks.length) {
      const avail = chunks[chunkIdx].byteLength - pos;
      if (avail <= 0) {
        chunkIdx++;
        pos = 0;
        continue;
      }
      const step = Math.min(rem, avail);
      pos += step;
      rem -= step;
    }
  };

  // Header: cstTotal (u32), cstUnique (u32)
  readUint32();
  const uniqueCount = Math.min(readUint32(), 2_000_000);
  const strings: string[] = [];

  for (let s = 0; s < uniqueCount; s++) {
    if (!ensureBytes(3)) break;
    const cch = readUint16();
    const flags = readUint8();
    let isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;

    const cRun = hasRich ? readUint16() : 0;
    const cbExtRst = hasExt ? readUint32() : 0;

    let charsRemaining = cch;
    let str = '';

    while (charsRemaining > 0 && chunkIdx < chunks.length) {
      const cur = chunks[chunkIdx];
      let availBytes = cur.byteLength - pos;
      if (availBytes <= 0) {
        chunkIdx++;
        pos = 0;
        if (chunkIdx >= chunks.length) break;
        // First byte of a CONTINUE record mid-string is a 1-byte grbit encoding flag!
        const contFlags = chunks[chunkIdx][pos++];
        isUtf16 = (contFlags & 0x01) !== 0;
        availBytes = chunks[chunkIdx].byteLength - pos;
      }

      const active = chunks[chunkIdx];
      if (isUtf16) {
        const charsAvail = Math.floor(availBytes / 2);
        const takeChars = Math.min(charsRemaining, charsAvail);
        if (takeChars === 0) {
          chunkIdx++;
          pos = 0;
          continue;
        }
        const byteLen = takeChars * 2;
        str += Buffer.from(active.buffer, active.byteOffset + pos, byteLen).toString('utf16le');
        pos += byteLen;
        charsRemaining -= takeChars;
      } else {
        const takeChars = Math.min(charsRemaining, availBytes);
        str += Buffer.from(active.buffer, active.byteOffset + pos, takeChars).toString('latin1');
        pos += takeChars;
        charsRemaining -= takeChars;
      }
    }

    if (cRun > 0) skipBytes(cRun * 4);
    if (cbExtRst > 0) skipBytes(cbExtRst);

    budget.consume(str);
    strings.push(str);
  }

  return strings;
}

function readXlUnicodeString(
  data: Uint8Array,
  offset: number,
  isBiff8: boolean,
  codepageName: string,
  shortLen = false,
): string {
  if (offset >= data.byteLength) return '';
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = offset;

  const cch = shortLen ? dv.getUint8(pos++) : dv.getUint16(pos, true);
  if (!shortLen) pos += 2;
  if (cch === 0 || pos >= data.byteLength) return '';

  if (!isBiff8) {
    const slice = data.subarray(pos, Math.min(data.byteLength, pos + cch));
    return iconv.decode(Buffer.from(slice), codepageName);
  }

  const flags = dv.getUint8(pos++);
  const isUtf16 = (flags & 0x01) !== 0;
  const hasExt = (flags & 0x04) !== 0;
  const hasRich = (flags & 0x08) !== 0;
  if (hasRich) pos += 2;
  if (hasExt) pos += 4;

  if (isUtf16) {
    const byteLen = Math.min(cch * 2, data.byteLength - pos);
    return Buffer.from(data.buffer, data.byteOffset + pos, byteLen).toString('utf16le');
  }
  const byteLen = Math.min(cch, data.byteLength - pos);
  return Buffer.from(data.buffer, data.byteOffset + pos, byteLen).toString('latin1');
}

function makeCell(
  rawValue: string,
  type: SpreadsheetCell['type'],
  budget: SpreadsheetStringBudget,
  maxCellChars: number,
): SpreadsheetCell {
  budget.consume(rawValue);
  const t = truncateCellText(rawValue, maxCellChars);
  return { value: t.value, fullLength: t.fullLength, truncated: t.truncated, type };
}

function setCell(
  rowMap: Map<number, SpreadsheetCell[]>,
  row: number,
  col: number,
  cell: SpreadsheetCell,
  limits: SpreadsheetGuardLimits,
): void {
  if (row < 0 || row >= limits.maxRowsPerSheet || col < 0 || col >= limits.maxColsPerSheet) return;
  let r = rowMap.get(row);
  if (!r) {
    r = [];
    rowMap.set(row, r);
  }
  while (r.length < col) {
    r.push({ value: '', fullLength: 0, truncated: false, type: 'empty' });
  }
  r[col] = cell;
}

function parseBiffWorksheet(
  stream: Uint8Array,
  bofOffset: number,
  sharedStrings: string[],
  isBiff8: boolean,
  codepageName: string,
  budget: SpreadsheetStringBudget,
  limits: SpreadsheetGuardLimits,
  xfIsDate: boolean[],
  use1904Date: boolean,
): { rows: SpreadsheetCell[][]; colCount: number } {
  const records = readRecords(stream, bofOffset);
  const rowMap = new Map<number, SpreadsheetCell[]>();
  let maxRow = -1;
  let maxCol = 0;
  let pendingFormulaPos: { row: number; col: number } | null = null;

  const formatNumeric = (num: number, xfIdx: number): { text: string; type: SpreadsheetCell['type'] } => {
    if (xfIdx >= 0 && xfIdx < xfIsDate.length && xfIsDate[xfIdx]) {
      return { text: excelSerialToIsoString(num, use1904Date), type: 'date' };
    }
    return {
      text: Number.isInteger(num) ? String(num) : String(Number(num.toPrecision(12))),
      type: 'number',
    };
  };

  for (const rec of records) {
    const d = rec.data;
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);

    if (rec.opcode === OP_STRING && pendingFormulaPos) {
      const str = readXlUnicodeString(d, 0, isBiff8, codepageName, false);
      setCell(
        rowMap,
        pendingFormulaPos.row,
        pendingFormulaPos.col,
        makeCell(str, 'formula', budget, limits.maxCellDisplayChars),
        limits,
      );
      maxRow = Math.max(maxRow, pendingFormulaPos.row);
      maxCol = Math.max(maxCol, pendingFormulaPos.col + 1);
      pendingFormulaPos = null;
      continue;
    }
    pendingFormulaPos = null;

    if (rec.opcode === OP_LABELSST && d.byteLength >= 10) {
      const row = dv.getUint16(0, true);
      const col = dv.getUint16(2, true);
      const sstIdx = dv.getUint32(6, true);
      const val = sstIdx < sharedStrings.length ? sharedStrings[sstIdx] : '';
      setCell(rowMap, row, col, makeCell(val, 'string', budget, limits.maxCellDisplayChars), limits);
      maxRow = Math.max(maxRow, row);
      maxCol = Math.max(maxCol, col + 1);
    } else if ((rec.opcode === OP_LABEL || rec.opcode === OP_RSTRING) && d.byteLength >= 8) {
      const row = dv.getUint16(0, true);
      const col = dv.getUint16(2, true);
      const val = readXlUnicodeString(d, 6, isBiff8, codepageName, false);
      setCell(rowMap, row, col, makeCell(val, 'string', budget, limits.maxCellDisplayChars), limits);
      maxRow = Math.max(maxRow, row);
      maxCol = Math.max(maxCol, col + 1);
    } else if (rec.opcode === OP_NUMBER && d.byteLength >= 14) {
      const row = dv.getUint16(0, true);
      const col = dv.getUint16(2, true);
      const xf = dv.getUint16(4, true);
      const num = dv.getFloat64(6, true);
      const fmt = formatNumeric(num, xf);
      setCell(rowMap, row, col, makeCell(fmt.text, fmt.type, budget, limits.maxCellDisplayChars), limits);
      maxRow = Math.max(maxRow, row);
      maxCol = Math.max(maxCol, col + 1);
    } else if (rec.opcode === OP_RK && d.byteLength >= 10) {
      const row = dv.getUint16(0, true);
      const col = dv.getUint16(2, true);
      const xf = dv.getUint16(4, true);
      const num = decodeRkNumber(dv.getUint32(6, true));
      const fmt = formatNumeric(num, xf);
      setCell(rowMap, row, col, makeCell(fmt.text, fmt.type, budget, limits.maxCellDisplayChars), limits);
      maxRow = Math.max(maxRow, row);
      maxCol = Math.max(maxCol, col + 1);
    } else if (rec.opcode === OP_MULRK && d.byteLength >= 12) {
      const row = dv.getUint16(0, true);
      const colFirst = dv.getUint16(2, true);
      const colLast = dv.getUint16(d.byteLength - 2, true);
      let pos = 4;
      for (let col = colFirst; col <= colLast && pos + 6 <= d.byteLength - 2; col++) {
        const xf = dv.getUint16(pos, true);
        const rk = dv.getUint32(pos + 2, true);
        pos += 6;
        const num = decodeRkNumber(rk);
        const fmt = formatNumeric(num, xf);
        setCell(rowMap, row, col, makeCell(fmt.text, fmt.type, budget, limits.maxCellDisplayChars), limits);
        maxCol = Math.max(maxCol, col + 1);
      }
      maxRow = Math.max(maxRow, row);
    } else if (rec.opcode === OP_MERGEDCELLS && d.byteLength >= 10) {
      // Validate merged cell bounds against merge span bomb limit
      const count = dv.getUint16(0, true);
      for (let m = 0; m < count && 2 + (m + 1) * 8 <= d.byteLength; m++) {
        const base = 2 + m * 8;
        const r1 = dv.getUint16(base, true);
        const r2 = dv.getUint16(base + 2, true);
        const c1 = dv.getUint16(base + 4, true);
        const c2 = dv.getUint16(base + 6, true);
        const span = Math.max(1, r2 - r1 + 1) * Math.max(1, c2 - c1 + 1);
        if (span > limits.maxMergedCellSpan) {
          throw new Error(`BIFF8 merged cell span (${span}) exceeds safe limit (${limits.maxMergedCellSpan}).`);
        }
      }
    } else if (rec.opcode === OP_BOOLERR && d.byteLength >= 8) {
      const row = dv.getUint16(0, true);
      const col = dv.getUint16(2, true);
      const val = dv.getUint8(6);
      const isErr = dv.getUint8(7) !== 0;
      const text = isErr ? decodeErrorCode(val) : val !== 0 ? 'TRUE' : 'FALSE';
      setCell(
        rowMap,
        row,
        col,
        makeCell(text, isErr ? 'string' : 'boolean', budget, limits.maxCellDisplayChars),
        limits,
      );
      maxRow = Math.max(maxRow, row);
      maxCol = Math.max(maxCol, col + 1);
    } else if (rec.opcode === OP_FORMULA && d.byteLength >= 14) {
      const row = dv.getUint16(0, true);
      const col = dv.getUint16(2, true);
      const marker = dv.getUint16(12, true);
      if (marker === 0xffff) {
        const kind = dv.getUint8(6);
        if (kind === 0x00) {
          // String result follows in next STRING (0x0207) record
          pendingFormulaPos = { row, col };
        } else if (kind === 0x01) {
          const b = dv.getUint8(8) !== 0 ? 'TRUE' : 'FALSE';
          setCell(rowMap, row, col, makeCell(b, 'formula', budget, limits.maxCellDisplayChars), limits);
        } else if (kind === 0x02) {
          const e = decodeErrorCode(dv.getUint8(8));
          setCell(rowMap, row, col, makeCell(e, 'formula', budget, limits.maxCellDisplayChars), limits);
        } else {
          setCell(rowMap, row, col, { value: '', fullLength: 0, truncated: false, type: 'empty' }, limits);
        }
      } else {
        const num = dv.getFloat64(6, true);
        const text = Number.isInteger(num) ? String(num) : String(Number(num.toPrecision(12)));
        setCell(rowMap, row, col, makeCell(text, 'formula', budget, limits.maxCellDisplayChars), limits);
      }
      maxRow = Math.max(maxRow, row);
      maxCol = Math.max(maxCol, col + 1);
    }
  }

  const rows: SpreadsheetCell[][] = [];
  if (maxRow >= 0) {
    const cappedMaxRow = Math.min(maxRow, limits.maxRowsPerSheet - 1);
    for (let r = 0; r <= cappedMaxRow; r++) {
      rows.push(rowMap.get(r) ?? []);
    }
  }
  return { rows, colCount: maxCol };
}

function parseHtmlTableAsXls(
  bytes: Uint8Array,
  budget: SpreadsheetStringBudget,
  limits: SpreadsheetGuardLimits,
  overrideEncoding?: string,
): ParsedWorkbook {
  const { text, encoding } = detectAndDecodeBuffer(bytes, overrideEncoding);
  const rows: SpreadsheetCell[][] = [];
  let maxCol = 0;

  const trMatches = text.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
  for (const tr of trMatches.slice(0, limits.maxRowsPerSheet)) {
    const cellMatches = tr.match(/<t[dh]\b[^>]*>[\s\S]*?<\/t[dh]>/gi) ?? [];
    const rowCells = cellMatches.slice(0, limits.maxColsPerSheet).map((rawCell) => {
      const stripped = rawCell
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/\s+/g, ' ')
        .trim();
      return makeCell(stripped, 'string', budget, limits.maxCellDisplayChars);
    });
    maxCol = Math.max(maxCol, rowCells.length);
    rows.push(rowCells);
  }

  return {
    sheets: [{ name: 'HTML Table', rows, colCount: maxCol }],
    encoding,
    warnings: ['This .xls file is an HTML table saved with .xls extension. Parsed safely offline.'],
  };
}

function parseSpreadsheetMl2003AsXls(
  bytes: Uint8Array,
  budget: SpreadsheetStringBudget,
  limits: SpreadsheetGuardLimits,
): ParsedWorkbook {
  const { parsed, encoding } = parseSafeXmlBytes<Record<string, unknown>>(bytes);
  const wb = (parsed.Workbook ?? parsed['ss:Workbook']) as Record<string, unknown> | undefined;
  const rawSheets = wb?.Worksheet ?? wb?.['ss:Worksheet'];
  const sheetList = Array.isArray(rawSheets) ? rawSheets : rawSheets ? [rawSheets] : [];

  const sheets: ParsedSheetData[] = sheetList.map((ws, idx) => {
    const wsObj = ws as Record<string, unknown>;
    const name = String(wsObj['@_ss:Name'] ?? wsObj['@_Name'] ?? `Sheet ${idx + 1}`);
    const table = (wsObj.Table ?? wsObj['ss:Table']) as Record<string, unknown> | undefined;
    const rawRows = table?.Row ?? table?.['ss:Row'];
    const rowList = Array.isArray(rawRows) ? rawRows : rawRows ? [rawRows] : [];
    const rows: SpreadsheetCell[][] = [];
    let maxCol = 0;

    for (const r of rowList.slice(0, limits.maxRowsPerSheet)) {
      const rObj = r as Record<string, unknown>;
      const rawCells = rObj.Cell ?? rObj['ss:Cell'];
      const cellList = Array.isArray(rawCells) ? rawCells : rawCells ? [rawCells] : [];
      const rowCells: SpreadsheetCell[] = [];
      for (const c of cellList.slice(0, limits.maxColsPerSheet)) {
        const cObj = c as Record<string, unknown>;
        const data = cObj.Data ?? cObj['ss:Data'];
        const val =
          typeof data === 'string' || typeof data === 'number'
            ? String(data)
            : data && typeof data === 'object' && '#text' in (data as Record<string, unknown>)
              ? String((data as Record<string, unknown>)['#text'])
              : '';
        rowCells.push(makeCell(val, 'string', budget, limits.maxCellDisplayChars));
      }
      maxCol = Math.max(maxCol, rowCells.length);
      rows.push(rowCells);
    }

    return { name, rows, colCount: maxCol };
  });

  return {
    sheets,
    encoding,
    warnings: ['This .xls file is SpreadsheetML 2003 XML. Parsed safely via xmlGuard.'],
  };
}

/**
 * Native offline .xls parser supporting:
 * 1. Real OLE2 CFB / BIFF8 (Excel 97–2003) & BIFF5 (Excel 95)
 * 2. HTML tables disguised with .xls extension (common in Vietnamese ERP/gov exports)
 * 3. SpreadsheetML 2003 XML saved with .xls extension
 */
export function parseXlsWorkbook(
  bytes: Uint8Array,
  limits: SpreadsheetGuardLimits = DEFAULT_SPREADSHEET_LIMITS,
  overrideEncoding?: string,
): ParsedWorkbook {
  const budget = new SpreadsheetStringBudget(limits.maxTotalExpandedStringBytes);

  // Check if misnamed HTML or XML .xls export
  if (!isCfbHeader(bytes)) {
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 512))).toString('utf8').trimStart();
    if (/^<\?xml\b/i.test(head) || /<Workbook\b/i.test(head)) {
      return parseSpreadsheetMl2003AsXls(bytes, budget, limits);
    }
    if (/<(?:html|table|tr|head|meta)\b/i.test(head)) {
      return parseHtmlTableAsXls(bytes, budget, limits, overrideEncoding);
    }
    throw new Error('Unrecognized .xls format (neither OLE2 BIFF8, HTML table, nor SpreadsheetML XML).');
  }

  const cfb = new CfbReader(bytes);
  const workbookStream = cfb.getStream('Workbook') ?? cfb.getStream('Book');
  if (!workbookStream) {
    throw new Error('OLE2 container does not contain a "Workbook" or "Book" stream.');
  }

  const globalRecords = readRecords(workbookStream, 0);
  let isBiff8 = true;
  let use1904Date = false;
  let codepageName = 'win1252';
  const customFormats = new Map<number, string>();
  const xfNumFmtIds: number[] = [];
  const boundSheets: Array<{ name: string; bofOffset: number; sheetType: number }> = [];
  let sharedStrings: string[] = [];

  for (let i = 0; i < globalRecords.length; i++) {
    const rec = globalRecords[i];
    const d = rec.data;
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);

    if (rec.opcode === OP_BOF && d.byteLength >= 2) {
      const version = dv.getUint16(0, true);
      isBiff8 = version >= 0x0600;
    } else if (rec.opcode === OP_DATEMODE && d.byteLength >= 2) {
      use1904Date = dv.getUint16(0, true) === 1;
    } else if (rec.opcode === OP_CODEPAGE && d.byteLength >= 2) {
      codepageName = codepageToIconvName(dv.getUint16(0, true));
    } else if (rec.opcode === OP_FORMAT && d.byteLength >= 4) {
      const fmtIdx = dv.getUint16(0, true);
      const fmtStr = readXlUnicodeString(d, 2, isBiff8, codepageName, false);
      customFormats.set(fmtIdx, fmtStr);
    } else if (rec.opcode === OP_XF && d.byteLength >= 4) {
      xfNumFmtIds.push(dv.getUint16(2, true));
    } else if (rec.opcode === OP_BOUNDSHEET && d.byteLength >= 8) {
      const bofOffset = dv.getUint32(0, true);
      const sheetType = dv.getUint8(5);
      const name = readXlUnicodeString(d, 6, isBiff8, codepageName, true) || `Sheet ${boundSheets.length + 1}`;
      boundSheets.push({ name, bofOffset, sheetType });
    } else if (rec.opcode === OP_SST) {
      const sstChunks: Uint8Array[] = [d];
      while (i + 1 < globalRecords.length && globalRecords[i + 1].opcode === OP_CONTINUE) {
        i++;
        sstChunks.push(globalRecords[i].data);
      }
      sharedStrings = parseSstWithContinues(sstChunks, budget);
    }
  }

  const xfIsDate = xfNumFmtIds.map((fmtId) => {
    if (BUILTIN_DATE_NUMFMTS.has(fmtId)) return true;
    const custom = customFormats.get(fmtId);
    return custom ? isDateFormatString(custom) : false;
  });

  const sheets: ParsedSheetData[] = [];
  const warnings: string[] = [];

  for (const bs of boundSheets) {
    // sheetType 0x00 = worksheet (skip chart/macro/dialog sheets)
    if (bs.sheetType !== 0x00) continue;
    if (bs.bofOffset >= workbookStream.byteLength) continue;

    const parsed = parseBiffWorksheet(
      workbookStream,
      bs.bofOffset,
      sharedStrings,
      isBiff8,
      codepageName,
      budget,
      limits,
      xfIsDate,
      use1904Date,
    );
    sheets.push({
      name: bs.name,
      rows: parsed.rows,
      colCount: parsed.colCount,
    });
  }

  if (sheets.length === 0) {
    warnings.push('No readable worksheet streams found in this .xls file (may be password-encrypted).');
  }

  return { sheets, warnings };
}
