// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { safeUnzipEntries, DEFAULT_ARCHIVE_LIMITS, type ArchiveGuardLimits } from '../core/archiveGuard';
import type { SpreadsheetCell } from '../core/protocol';
import {
  DEFAULT_SPREADSHEET_LIMITS,
  SpreadsheetStringBudget,
  truncateCellText,
  type SpreadsheetGuardLimits,
} from '../core/spreadsheetGuard';
import type { ParsedSheetData, ParsedWorkbook } from './spreadsheetAdapter';

/**
 * Native Excel Binary (.xlsb / BIFF12) reader.
 * Parses ZIP-packaged `xl/workbook.bin`, `xl/sharedStrings.bin`, and `xl/worksheets/sheet*.bin`
 * using BIFF12 variable-length record IDs and sizes, enforcing archiveGuard + SpreadsheetStringBudget.
 */

interface Biff12Record {
  id: number;
  data: Uint8Array;
}

const BRT_BUNDLE_SH = 0x009c;
const BRT_SST_ITEM = 0x0013;
const BRT_ROW_HDR = 0x0000;
const BRT_CELL_RK = 0x0002;
const BRT_CELL_ERROR = 0x0003;
const BRT_CELL_BOOL = 0x0004;
const BRT_CELL_REAL = 0x0005;
const BRT_CELL_ST = 0x0006;
const BRT_CELL_ISST = 0x0007;
const BRT_FML_STRING = 0x0008;
const BRT_FML_NUM = 0x0009;
const BRT_FML_BOOL = 0x000a;
const BRT_FML_ERROR = 0x000b;

function readBiff12Records(stream: Uint8Array): Biff12Record[] {
  const records: Biff12Record[] = [];
  let pos = 0;

  while (pos < stream.byteLength) {
    // 1-2 byte varint record ID
    let id = stream[pos++];
    if ((id & 0x80) !== 0 && pos < stream.byteLength) {
      id = (id & 0x7f) | ((stream[pos++] & 0x7f) << 7);
    }

    // 1-4 byte varint record length (7 bits per byte)
    let len = 0;
    let shift = 0;
    for (let i = 0; i < 4 && pos < stream.byteLength; i++) {
      const b = stream[pos++];
      len |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }

    const end = Math.min(stream.byteLength, pos + len);
    records.push({ id, data: stream.subarray(pos, end) });
    pos = end;
  }

  return records;
}

function readXlWideString(data: Uint8Array, offset: number): { text: string; nextOffset: number } {
  if (offset + 4 > data.byteLength) return { text: '', nextOffset: data.byteLength };
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const cch = dv.getUint32(offset, true);
  const start = offset + 4;
  const byteLen = Math.min(cch * 2, Math.max(0, data.byteLength - start));
  const evenLen = byteLen - (byteLen % 2);
  const text = Buffer.from(data.buffer, data.byteOffset + start, evenLen).toString('utf16le');
  return { text, nextOffset: start + evenLen };
}

function decodeRk(rk: number): number {
  const isDiv100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2;
  } else {
    const ab = new ArrayBuffer(8);
    const dv = new DataView(ab);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, rk & 0xfffffffc, true);
    val = dv.getFloat64(0, true);
  }
  return isDiv100 ? val / 100 : val;
}

export function parseXlsbWorkbook(
  bytes: Uint8Array,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
  sheetLimits: SpreadsheetGuardLimits = DEFAULT_SPREADSHEET_LIMITS,
): ParsedWorkbook {
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  const budget = new SpreadsheetStringBudget(sheetLimits.maxTotalExpandedStringBytes);
  const warnings: string[] = ['Binary .xlsb parsed natively offline (BIFF12). Saving edits exports to modern .xlsx.'];

  // 1. Parse sharedStrings.bin
  const sharedStrings: string[] = [];
  const ssBin = files['xl/sharedStrings.bin'];
  if (ssBin) {
    for (const rec of readBiff12Records(ssBin)) {
      if (rec.id === BRT_SST_ITEM && rec.data.byteLength >= 5) {
        // 1 byte flags + XLWideString
        const { text } = readXlWideString(rec.data, 1);
        budget.consume(text);
        sharedStrings.push(text);
      }
    }
  }

  // 2. Sheet names from xl/workbook.bin
  const sheetNames: string[] = [];
  const wbBin = files['xl/workbook.bin'];
  if (wbBin) {
    for (const rec of readBiff12Records(wbBin)) {
      if (rec.id === BRT_BUNDLE_SH && rec.data.byteLength >= 12) {
        // hsState (u32) + iTabID (u32) + strRelID (XLWideString) + strName (XLWideString)
        const rel = readXlWideString(rec.data, 8);
        const nameRes = readXlWideString(rec.data, rel.nextOffset);
        sheetNames.push(nameRes.text || `Sheet ${sheetNames.length + 1}`);
      }
    }
  }

  // 3. Parse worksheets
  const sheetPaths = Object.keys(files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.bin$/i.test(k))
    .sort((a, b) => {
      const na = parseInt(a.match(/sheet(\d+)\.bin$/i)?.[1] ?? '0', 10);
      const nb = parseInt(b.match(/sheet(\d+)\.bin$/i)?.[1] ?? '0', 10);
      return na - nb;
    });

  const sheets: ParsedSheetData[] = [];

  for (let sIdx = 0; sIdx < sheetPaths.length; sIdx++) {
    const bin = files[sheetPaths[sIdx]];
    const records = readBiff12Records(bin);
    const rowMap = new Map<number, SpreadsheetCell[]>();
    let currentRow = 0;
    let maxRow = -1;
    let maxCol = 0;

    const put = (col: number, raw: string, type: SpreadsheetCell['type']) => {
      if (currentRow >= sheetLimits.maxRowsPerSheet || col >= sheetLimits.maxColsPerSheet) return;
      budget.consume(raw);
      const t = truncateCellText(raw, sheetLimits.maxCellDisplayChars);
      let rowArr = rowMap.get(currentRow);
      if (!rowArr) {
        rowArr = [];
        rowMap.set(currentRow, rowArr);
      }
      while (rowArr.length < col) {
        rowArr.push({ value: '', fullLength: 0, truncated: false, type: 'empty' });
      }
      rowArr[col] = { value: t.value, fullLength: t.fullLength, truncated: t.truncated, type };
      maxRow = Math.max(maxRow, currentRow);
      maxCol = Math.max(maxCol, col + 1);
    };

    for (const rec of records) {
      const d = rec.data;
      const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);

      if (rec.id === BRT_ROW_HDR && d.byteLength >= 4) {
        currentRow = dv.getUint32(0, true);
      } else if (rec.id === BRT_CELL_ISST && d.byteLength >= 12) {
        const col = dv.getUint32(0, true);
        const idx = dv.getUint32(8, true);
        put(col, idx < sharedStrings.length ? sharedStrings[idx] : '', 'string');
      } else if ((rec.id === BRT_CELL_ST || rec.id === BRT_FML_STRING) && d.byteLength >= 12) {
        const col = dv.getUint32(0, true);
        const { text } = readXlWideString(d, 8);
        put(col, text, rec.id === BRT_FML_STRING ? 'formula' : 'string');
      } else if (rec.id === BRT_CELL_RK && d.byteLength >= 12) {
        const col = dv.getUint32(0, true);
        const num = decodeRk(dv.getUint32(8, true));
        put(col, Number.isInteger(num) ? String(num) : String(Number(num.toPrecision(12))), 'number');
      } else if ((rec.id === BRT_CELL_REAL || rec.id === BRT_FML_NUM) && d.byteLength >= 16) {
        const col = dv.getUint32(0, true);
        const num = dv.getFloat64(8, true);
        put(
          col,
          Number.isInteger(num) ? String(num) : String(Number(num.toPrecision(12))),
          rec.id === BRT_FML_NUM ? 'formula' : 'number',
        );
      } else if ((rec.id === BRT_CELL_BOOL || rec.id === BRT_FML_BOOL) && d.byteLength >= 9) {
        const col = dv.getUint32(0, true);
        put(col, d[8] !== 0 ? 'TRUE' : 'FALSE', rec.id === BRT_FML_BOOL ? 'formula' : 'boolean');
      } else if ((rec.id === BRT_CELL_ERROR || rec.id === BRT_FML_ERROR) && d.byteLength >= 9) {
        const col = dv.getUint32(0, true);
        put(col, `#ERR(${d[8]})`, 'string');
      }
    }

    const rows: SpreadsheetCell[][] = [];
    for (let r = 0; r <= Math.min(maxRow, sheetLimits.maxRowsPerSheet - 1); r++) {
      rows.push(rowMap.get(r) ?? []);
    }

    sheets.push({
      name: sheetNames[sIdx] ?? `Sheet ${sIdx + 1}`,
      rows,
      colCount: maxCol,
    });
  }

  return { sheets, warnings };
}
