// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { describe, expect, it } from 'vitest';
import type { ParsedSheetData } from '../../src/adapters/spreadsheetAdapter';
import type { SpreadsheetCell } from '../../src/core/protocol';
import {
  extractHighlightTerms,
  filterSheetRows,
  findHighlightRanges,
  formatRowsAsTsv,
  invalidateSheetSearchIndex,
} from '../../src/core/spreadsheetSearch';

function cell(value: string, formula?: string): SpreadsheetCell {
  return {
    value,
    fullLength: value.length,
    truncated: false,
    formula,
    type: formula ? 'formula' : value === '' ? 'empty' : /^-?\d+(?:\.\d+)?$/.test(value) ? 'number' : 'string',
  };
}

function makeSampleSheet(): ParsedSheetData {
  return {
    name: 'Provinces',
    colCount: 5,
    rows: [
      [cell('Mã'), cell('Tên'), cell('Dân số'), cell('Cấp'), cell('Ghi chú')],
      [cell('01'), cell('Thành phố Hà Nội'), cell('8,500,000'), cell('Thành phố Trung ương'), cell('')],
      [cell('66'), cell('Tỉnh Đắk Lắk'), cell('1,900,000'), cell('Tỉnh'), cell('Tây Nguyên')],
      [cell('48'), cell('Thành phố Đà Nẵng'), cell('1,200,000'), cell('Thành phố Trung ương'), cell('Miền Trung')],
      [cell('04'), cell('Tỉnh Cao Bằng'), cell('540,000'), cell('Tỉnh'), cell('=SUM(C2:C4)', 'SUM(C2:C4)')],
    ],
  };
}

describe('Spreadsheet Advanced Filter Engine', () => {
  it('supports accent-insensitive Vietnamese search and pins header row when keepHeader=true', () => {
    const sheet = makeSampleSheet();
    const res = filterSheetRows(sheet, 'dak lak', { keepHeader: true });
    expect(res.error).toBeUndefined();
    expect(res.matchedIndices).toEqual([2]);

    const resMulti = filterSheetRows(sheet, 'thanh pho', { keepHeader: true });
    expect(resMulti.matchedIndices).toEqual([1, 3]);
  });

  it('supports OR (|), exclusion (-term), quoted phrases, and column prefixes (A:, D:)', () => {
    const sheet = makeSampleSheet();
    expect(filterSheetRows(sheet, 'ha noi | cao bang', { keepHeader: true }).matchedIndices).toEqual([1, 4]);
    expect(filterSheetRows(sheet, 'thanh pho -"ha noi"', { keepHeader: true }).matchedIndices).toEqual([3]);
    expect(filterSheetRows(sheet, 'thanh pho -noi', { keepHeader: true }).matchedIndices).toEqual([3]);
    expect(filterSheetRows(sheet, '"da nang"', { keepHeader: true }).matchedIndices).toEqual([3]);
    expect(filterSheetRows(sheet, 'D:Tinh B:dak', { keepHeader: true }).matchedIndices).toEqual([2]);
    expect(filterSheetRows(sheet, '66', { columnIndex: 0, keepHeader: true }).matchedIndices).toEqual([2]);
    expect(filterSheetRows(sheet, '66', { columnIndex: 1, keepHeader: true }).matchedIndices).toEqual([]);
  });

  it('supports numeric comparisons (>, <=, =, !=, range) and is:empty / is:nonempty / is:formula', () => {
    const sheet = makeSampleSheet();
    expect(filterSheetRows(sheet, '>2000000', { columnIndex: 2, keepHeader: true }).matchedIndices).toEqual([1]);
    expect(filterSheetRows(sheet, '1000000..2000000', { columnIndex: 2, keepHeader: true }).matchedIndices).toEqual([2, 3]);
    expect(filterSheetRows(sheet, '<=540000', { columnIndex: 2, keepHeader: true }).matchedIndices).toEqual([4]);
    expect(filterSheetRows(sheet, 'is:empty', { columnIndex: 4, keepHeader: true }).matchedIndices).toEqual([1]);
    expect(filterSheetRows(sheet, 'is:formula', { keepHeader: true }).matchedIndices).toEqual([4]);
  });

  it('supports exact case/accent mode and safe Regex mode with error reporting', () => {
    const sheet = makeSampleSheet();
    expect(filterSheetRows(sheet, 'Đắk Lắk', { matchExact: true, keepHeader: true }).matchedIndices).toEqual([2]);
    expect(filterSheetRows(sheet, 'dak lak', { matchExact: true, keepHeader: true }).matchedIndices).toEqual([]);
    expect(filterSheetRows(sheet, '^Thành phố', { useRegex: true, columnIndex: 1, keepHeader: true }).matchedIndices).toEqual([1, 3]);

    const bad = filterSheetRows(sheet, '[unclosed', { useRegex: true, keepHeader: true });
    expect(bad.error).toBeTruthy();
    expect(bad.matchedIndices).toEqual([]);
  });

  it('reflects cell edits immediately after cache invalidation', () => {
    const sheet = makeSampleSheet();
    expect(filterSheetRows(sheet, 'Quang Ninh', { keepHeader: true }).matchedIndices).toEqual([]);
    sheet.rows[4][1] = cell('Tỉnh Quảng Ninh');
    invalidateSheetSearchIndex(sheet);
    expect(filterSheetRows(sheet, 'Quang Ninh', { keepHeader: true }).matchedIndices).toEqual([4]);
  });

  it('maps accent-folded Vietnamese highlight spans accurately and formats TSV export', () => {
    const terms = extractHighlightTerms('dak lak -hanoi >100', false);
    expect(terms).toEqual(['dak', 'lak']);
    const text = 'Tỉnh Đắk Lắk';
    const ranges = findHighlightRanges(text, terms, false);
    expect(ranges.map(([s, e]) => text.slice(s, e))).toEqual(['Đắk', 'Lắk']);

    const sheet = makeSampleSheet();
    const tsv = formatRowsAsTsv(sheet, [2], true);
    expect(tsv.split('\n')).toHaveLength(2);
    expect(tsv).toContain('Mã\tTên\tDân số\tCấp\tGhi chú');
    expect(tsv).toContain('66\tTỉnh Đắk Lắk\t1,900,000\tTỉnh\tTây Nguyên');
  });
});
