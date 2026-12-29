// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import type { ParsedSheetData } from '../adapters/spreadsheetAdapter';
import type { SpreadsheetCell } from './protocol';

const VI_COLLATOR = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const NON_ASCII_RE = /[^\x20-\x7e]/;

/**
 * Normalizes text for accent-insensitive Vietnamese & Latin search:
 * - Fast path for pure ASCII (no NFD allocation).
 * - Strips combining marks and maps `đ`/`Đ` -> `d`.
 */
export function foldVietnameseAccents(input: string): string {
  if (!input) return '';
  if (!NON_ASCII_RE.test(input)) return input.toLowerCase();
  return input
    .normalize('NFD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

interface CachedSheetSearchIndex {
  rowCount: number;
  colCount: number;
  /** Folded searchable text per row (space-delimited cell values + formulas) */
  foldedRows: string[];
}

const searchIndexCache = new WeakMap<ParsedSheetData, CachedSheetSearchIndex>();

export function invalidateSheetSearchIndex(sheet: ParsedSheetData): void {
  searchIndexCache.delete(sheet);
}

function getOrBuildSearchIndex(sheet: ParsedSheetData): CachedSheetSearchIndex {
  const existing = searchIndexCache.get(sheet);
  if (existing && existing.rowCount === sheet.rows.length && existing.colCount === sheet.colCount) {
    return existing;
  }

  const foldedRows = new Array<string>(sheet.rows.length);
  for (let r = 0; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    if (!row || row.length === 0) {
      foldedRows[r] = '';
      continue;
    }
    const parts: string[] = [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (!cell) continue;
      if (cell.value) parts.push(foldVietnameseAccents(cell.value));
      if (cell.formula) parts.push(foldVietnameseAccents(cell.formula));
    }
    foldedRows[r] = parts.join('\x1f');
  }

  const index: CachedSheetSearchIndex = {
    rowCount: sheet.rows.length,
    colCount: sheet.colCount,
    foldedRows,
  };
  searchIndexCache.set(sheet, index);
  return index;
}

/**
 * Multi-token accent-insensitive Vietnamese search over an entire sheet using cached folded rows.
 * Example: query `"bac ninh phuong"` matches `"Thành phố Bắc Ninh | Phường Bắc Giang"`.
 */
export function searchSheetRows(sheet: ParsedSheetData, rawQuery: string): number[] {
  const foldedQuery = foldVietnameseAccents(rawQuery).trim();
  if (!foldedQuery) return [];
  const tokens = foldedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const index = getOrBuildSearchIndex(sheet);
  const matched: number[] = [];
  const rows = index.foldedRows;

  if (tokens.length === 1) {
    const tok = tokens[0];
    for (let r = 0; r < rows.length; r++) {
      if (rows[r].includes(tok)) matched.push(r);
    }
    return matched;
  }

  for (let r = 0; r < rows.length; r++) {
    const hay = rows[r];
    let ok = true;
    for (let t = 0; t < tokens.length; t++) {
      if (!hay.includes(tokens[t])) {
        ok = false;
        break;
      }
    }
    if (ok) matched.push(r);
  }
  return matched;
}

/**
 * Schwartzian Transform (Decorate-Sort-Undecorate) using pre-parsed numeric keys
 * and a reusable Vietnamese numeric `Intl.Collator` (3-5x faster on large sheets).
 * Preserves row 0 as the header row.
 */
export function sortSheetRowsSchwartzian(
  rows: SpreadsheetCell[][],
  col: number,
  asc: boolean,
): SpreadsheetCell[][] {
  if (rows.length <= 2) return rows;
  const header = rows[0];
  const decorated = new Array<{
    row: SpreadsheetCell[];
    isEmpty: boolean;
    num: number;
    hasNum: boolean;
    text: string;
  }>(rows.length - 1);

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const raw = row[col]?.value ?? '';
    const trimmed = raw.trim();
    if (!trimmed) {
      decorated[i - 1] = { row, isEmpty: true, num: NaN, hasNum: false, text: '' };
      continue;
    }
    const cleanedNum = trimmed.replace(/,/g, '').replace(/\s*[₫$€%]$/, '').replace(/^[$€]/, '');
    const parsedNum = /^-?\d+(?:\.\d+)?$/.test(cleanedNum) ? Number(cleanedNum) : NaN;
    decorated[i - 1] = {
      row,
      isEmpty: false,
      num: parsedNum,
      hasNum: Number.isFinite(parsedNum),
      text: trimmed,
    };
  }

  const dir = asc ? 1 : -1;
  decorated.sort((a, b) => {
    if (a.isEmpty && b.isEmpty) return 0;
    if (a.isEmpty) return 1; // Always push empty rows to the bottom
    if (b.isEmpty) return -1;
    if (a.hasNum && b.hasNum) {
      return (a.num - b.num) * dir;
    }
    return VI_COLLATOR.compare(a.text, b.text) * dir;
  });

  const out = new Array<SpreadsheetCell[]>(rows.length);
  out[0] = header;
  for (let i = 0; i < decorated.length; i++) {
    out[i + 1] = decorated[i].row;
  }
  return out;
}
