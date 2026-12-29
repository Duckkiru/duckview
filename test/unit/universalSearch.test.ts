// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_SEARCH_REGEX_LEN,
  compileSmartMatcher,
  findTextHighlightRanges,
  foldVietnameseAccents,
  matchesSmartText,
  searchLinesInText,
} from '../../src/core/textSearch';
import { SqliteEngine } from '../../src/workers/sqliteWorker';

const ROOT = join(__dirname, '..', '..');
const WASM_PATH = join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');

describe('Universal textSearch core', () => {
  it('folds Vietnamese diacritics and đ/Đ accurately', () => {
    expect(foldVietnameseAccents('Tỉnh Đắk Lắk — Thành phố Đà Nẵng')).toBe('tinh dak lak — thanh pho da nang');
    expect(foldVietnameseAccents('ASCII_123')).toBe('ascii_123');
  });

  it('supports multi-token AND, OR (|), negation (-), and quoted phrases', () => {
    expect(matchesSmartText('Tỉnh Đắk Lắk', 'dak lak').matched).toBe(true);
    expect(matchesSmartText('Tỉnh Đắk Lắk', 'dak noi').matched).toBe(false);
    expect(matchesSmartText('Thành phố Đà Nẵng', 'dak lak | da nang').matched).toBe(true);
    expect(matchesSmartText('Thành phố Hà Nội', 'thanh pho -"ha noi"').matched).toBe(false);
    expect(matchesSmartText('Thành phố Đà Nẵng', 'thanh pho -"ha noi"').matched).toBe(true);
  });

  it('supports Aa exact case/accent mode and safe bounded Regex mode', () => {
    expect(matchesSmartText('Tỉnh Đắk Lắk', 'dak lak', { matchExact: true }).matched).toBe(false);
    expect(matchesSmartText('Tỉnh Đắk Lắk', 'Đắk Lắk', { matchExact: true }).matched).toBe(true);

    expect(matchesSmartText('Mã 66 - Đắk Lắk', '^Mã\\s+\\d+', { useRegex: true }).matched).toBe(true);
    expect(matchesSmartText('abc', '([unclosed', { useRegex: true }).error).toBeTruthy();

    const overlong = 'a'.repeat(MAX_SEARCH_REGEX_LEN + 5);
    expect(compileSmartMatcher(overlong, { useRegex: true }).error).toContain('too long');
  });

  it('maps accent-folded highlight ranges back to exact UTF-16 spans in original Vietnamese text', () => {
    const src = 'Tỉnh Đắk Lắk và Thành phố Đà Nẵng';
    const ranges = findTextHighlightRanges(src, 'dak lak | da nang');
    const slices = ranges.map(([s, e]) => src.slice(s, e));
    expect(slices).toEqual(['Đắk', 'Lắk', 'Đà', 'Nẵng']);

    const quoted = findTextHighlightRanges(src, '"dak lak"');
    expect(quoted.map(([s, e]) => src.slice(s, e))).toEqual(['Đắk Lắk']);

    const regexSpans = findTextHighlightRanges('ID: 01, ID: 66', 'ID:\\s*\\d+', { useRegex: true });
    expect(regexSpans.map(([s, e]) => 'ID: 01, ID: 66'.slice(s, e))).toEqual(['ID: 01', 'ID: 66']);
  });

  it('searches lines and reports matching line indices and total hit count', () => {
    const doc = [
      '01 Thành phố Hà Nội',
      '48 Thành phố Đà Nẵng',
      '66 Tỉnh Đắk Lắk',
      '68 Tỉnh Lâm Đồng',
    ].join('\n');

    const res = searchLinesInText(doc, 'thanh pho | dak lak');
    expect(res.error).toBeUndefined();
    expect(res.matchingLineIndices).toEqual([0, 1, 2]);
    expect(res.totalMatchCount).toBeGreaterThanOrEqual(3);
  });
});

describe('SQLite Worker smart Vietnamese & column-scoped browse search', () => {
  it('filters Vietnamese diacritics, OR, negation, and specific column via ufv_fold()', async () => {
    const engine = new SqliteEngine();
    try {
      await engine.open(new Uint8Array(), WASM_PATH);
      engine.setEditMode(true);
      engine.runSql(
        'CREATE TABLE provinces (code TEXT PRIMARY KEY, name TEXT NOT NULL, region TEXT NOT NULL);',
      );
      engine.insertRow({ table: 'provinces', values: { code: '01', name: 'Thành phố Hà Nội', region: 'Bắc Bộ' } });
      engine.insertRow({ table: 'provinces', values: { code: '48', name: 'Thành phố Đà Nẵng', region: 'Trung Bộ' } });
      engine.insertRow({ table: 'provinces', values: { code: '66', name: 'Tỉnh Đắk Lắk', region: 'Tây Nguyên' } });
      engine.setEditMode(false);

      const accentHit = engine.browse('provinces', { filter: 'dak lak' });
      expect(accentHit.totalRows).toBe(1);
      expect(accentHit.rows[0]?.[2]).toBe('Tỉnh Đắk Lắk');

      const orHit = engine.browse('provinces', { filter: 'dak lak | da nang' });
      expect(orHit.totalRows).toBe(2);

      const negHit = engine.browse('provinces', { filter: 'thanh pho -"ha noi"' });
      expect(negHit.totalRows).toBe(1);
      expect(negHit.rows[0]?.[2]).toBe('Thành phố Đà Nẵng');

      const colScopedHit = engine.browse('provinces', { filter: 'tay nguyen', filterCol: 'region' });
      expect(colScopedHit.totalRows).toBe(1);
      expect(colScopedHit.rows[0]?.[2]).toBe('Tỉnh Đắk Lắk');

      const colScopedMiss = engine.browse('provinces', { filter: 'tay nguyen', filterCol: 'name' });
      expect(colScopedMiss.totalRows).toBe(0);
    } finally {
      engine.close();
    }
  });
});
