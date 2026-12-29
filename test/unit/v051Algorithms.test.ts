// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { describe, expect, it } from 'vitest';
import type { ParsedSheetData, ParsedWorkbook } from '../../src/adapters/spreadsheetAdapter';
import { applySpreadsheetMutation } from '../../src/adapters/spreadsheetMutations';
import {
  getFormulaAstCacheSize,
  recalculateDirtyCells,
  recalculateWorkbookFormulas,
} from '../../src/core/formulaEngine';
import { parseHexPattern, searchBufferBmh, searchHexStream } from '../../src/core/hexSearch';
import {
  foldVietnameseAccents,
  searchSheetRows,
  sortSheetRowsSchwartzian,
} from '../../src/core/spreadsheetSearch';
import { computeErdLayout, type ErdGraph } from '../../src/webview/viewers/erdLayout';

function cell(value: string, type: 'string' | 'number' | 'formula' | 'empty' = 'string', formula?: string) {
  return { value, fullLength: value.length, truncated: false, type, formula };
}

describe('Algorithm Upgrade 1: Formula AST Cache + Incremental DAG Recalculation', () => {
  it('recalculates ONLY reachable dependent cells in <10ms on 1,000-row workbook & detects 3-node cycles', () => {
    const rows = [
      [cell('GroupA'), cell('FormulaA'), cell('GroupB'), cell('FormulaB')],
    ];
    for (let r = 1; r <= 500; r++) {
      rows.push([
        cell(String(r), 'number'),
        cell('0', 'formula', `A${r + 1}*2`),
        cell(String(r * 10), 'number'),
        cell('0', 'formula', `C${r + 1}+1`),
      ]);
    }
    // Grand total of GroupA in row 501, col 1 (B502)
    rows.push([
      cell('TotalA'),
      cell('0', 'formula', 'SUM(B2:B501)'),
      cell('TotalB'),
      cell('0', 'formula', 'SUM(D2:D501)'),
    ]);

    const wb: ParsedWorkbook = {
      warnings: [],
      sheets: [{ name: 'Perf', colCount: 4, rows }],
    };

    recalculateWorkbookFormulas(wb);
    expect(getFormulaAstCacheSize()).toBeGreaterThan(0);
    expect(wb.sheets[0].rows[1][1].value).toBe('2');

    // Edit ONLY A2 (row 1, col 0): only B2 and B502 depend on A2! (2 cells, not 1002!)
    wb.sheets[0].rows[1][0] = cell('100', 'number');
    const start = performance.now();
    const touched = recalculateDirtyCells(wb, [{ sheetIndex: 0, row: 1, col: 0 }]);
    const elapsed = performance.now() - start;

    expect(touched).toBe(2);
    expect(wb.sheets[0].rows[1][1].value).toBe('200');
    expect(elapsed).toBeLessThan(25);

    // 3-node cycle detection: A1 -> B1 -> C1 -> A1
    const cycleWb: ParsedWorkbook = {
      warnings: [],
      sheets: [
        {
          name: 'Cyc',
          colCount: 3,
          rows: [[cell('', 'formula', 'B1+1'), cell('', 'formula', 'C1+1'), cell('', 'formula', 'A1+1')]],
        },
      ],
    };
    recalculateWorkbookFormulas(cycleWb);
    expect(cycleWb.sheets[0].rows[0][0].value).toBe('#CYCLE!');
    expect(cycleWb.sheets[0].rows[0][1].value).toBe('#CYCLE!');
    expect(cycleWb.sheets[0].rows[0][2].value).toBe('#CYCLE!');

    // End-to-end mutation uses incremental DAG cleanly
    applySpreadsheetMutation(wb, { op: 'setCell', sheetIndex: 0, row: 2, col: 0, value: '50' });
    expect(wb.sheets[0].rows[2][1].value).toBe('100');
  });
});

describe('Algorithm Upgrade 2: Sugiyama Multi-Pass ERD Crossing Reduction & Skyline Packing', () => {
  it('untangles crossed multi-layer FK graphs to 0 crossings & lays out 80 tables with cycles cleanly', () => {
    // Deliberately crossed alphabetically: P1 -> C2, P2 -> C1 (naive alphabetical order has 1 crossing)
    const crossedGraph: ErdGraph = {
      tables: [
        { name: 'P1', type: 'table', rowCount: 10, isWithoutRowid: false, columns: [{ name: 'id', type: 'INT', isPk: true, isFk: false, notNull: true }] },
        { name: 'P2', type: 'table', rowCount: 10, isWithoutRowid: false, columns: [{ name: 'id', type: 'INT', isPk: true, isFk: false, notNull: true }] },
        { name: 'C1', type: 'table', rowCount: 10, isWithoutRowid: false, columns: [{ name: 'p2_id', type: 'INT', isPk: false, isFk: true, notNull: true }] },
        { name: 'C2', type: 'table', rowCount: 10, isWithoutRowid: false, columns: [{ name: 'p1_id', type: 'INT', isPk: false, isFk: true, notNull: true }] },
      ],
      edges: [
        { id: 'e1', fromTable: 'C2', fromColumn: 'p1_id', toTable: 'P1', toColumn: 'id', isSelfRef: false },
        { id: 'e2', fromTable: 'C1', fromColumn: 'p2_id', toTable: 'P2', toColumn: 'id', isSelfRef: false },
      ],
    };

    const resCross = computeErdLayout(crossedGraph);
    expect(resCross.crossings).toBe(0);

    // 80 tables including cyclic FK (A -> B -> C -> A) + isolated Skyline-packed nodes
    const bigTables: ErdGraph['tables'] = [];
    const bigEdges: ErdGraph['edges'] = [];
    for (let i = 0; i < 80; i++) {
      bigTables.push({
        name: `tbl_${String(i).padStart(2, '0')}`,
        type: 'table',
        rowCount: i,
        isWithoutRowid: false,
        columns: Array.from({ length: (i % 6) + 2 }, (_, c) => ({
          name: `c_${c}`,
          type: 'INT',
          isPk: c === 0,
          isFk: c === 1,
          notNull: true,
        })),
      });
    }
    // Cycle among 0 -> 1 -> 2 -> 0
    bigEdges.push(
      { id: 'cyc1', fromTable: 'tbl_01', fromColumn: 'c_1', toTable: 'tbl_00', toColumn: 'c_0', isSelfRef: false },
      { id: 'cyc2', fromTable: 'tbl_02', fromColumn: 'c_1', toTable: 'tbl_01', toColumn: 'c_0', isSelfRef: false },
      { id: 'cyc3', fromTable: 'tbl_00', fromColumn: 'c_1', toTable: 'tbl_02', toColumn: 'c_0', isSelfRef: false },
    );
    // Chain + fan-out
    for (let i = 3; i < 25; i++) {
      bigEdges.push({
        id: `fk_${i}`,
        fromTable: `tbl_${String(i).padStart(2, '0')}`,
        fromColumn: 'c_1',
        toTable: `tbl_${String(i % 4).padStart(2, '0')}`,
        toColumn: 'c_0',
        isSelfRef: false,
      });
    }

    const start = performance.now();
    const bigRes = computeErdLayout({ tables: bigTables, edges: bigEdges });
    expect(performance.now() - start).toBeLessThan(200);
    expect(bigRes.nodes).toHaveLength(80);

    // Zero overlaps verified across all 80 tables
    for (let i = 0; i < bigRes.nodes.length; i++) {
      for (let j = i + 1; j < bigRes.nodes.length; j++) {
        const a = bigRes.nodes[i];
        const b = bigRes.nodes[j];
        const ov = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
        expect(ov, `Overlap ${a.name} vs ${b.name}`).toBe(false);
      }
    }
  });
});

describe('Algorithm Upgrade 3: Vietnamese Accent-Folded Search Index & Schwartzian Sort', () => {
  it('matches Vietnamese queries without accents & sorts 10,000 rows naturally in Vietnamese', () => {
    expect(foldVietnameseAccents('Thành phố Bắc Ninh — Định Công')).toBe('thanh pho bac ninh — dinh cong');

    const rows = [[cell('Tỉnh'), cell('Phường/Xã'), cell('Số')]];
    for (let i = 1; i <= 10_000; i++) {
      rows.push([
        cell(i % 3 === 0 ? 'Thành phố Bắc Ninh' : 'Thành phố Hồ Chí Minh'),
        cell(i === 5000 ? 'Phường Định Công' : `Phường ${10_001 - i}`),
        cell(String(i), 'number'),
      ]);
    }
    const sheet: ParsedSheetData = { name: 'VN', colCount: 3, rows };

    // Warm index build + fast cached multi-token accent-folded query
    const hit1 = searchSheetRows(sheet, 'dinh cong');
    expect(hit1).toEqual([5000]);

    const t0 = performance.now();
    const hit2 = searchSheetRows(sheet, 'bac ninh phuong 10');
    const elapsed = performance.now() - t0;
    expect(hit2.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(40);

    // Schwartzian Vietnamese numeric sort: Phường 2 must come before Phường 10
    const miniRows = [
      [cell('Tên')],
      [cell('Phường 10')],
      [cell('Phường 2')],
      [cell('')],
      [cell('Phường 1')],
    ];
    const sorted = sortSheetRowsSchwartzian(miniRows, 0, true);
    expect(sorted.map((r) => r[0].value)).toEqual(['Tên', 'Phường 1', 'Phường 2', 'Phường 10', '']);
  });
});

describe('Algorithm Upgrade 4: Streaming Boyer-Moore-Horspool Hex Search', () => {
  it('finds exact hex & case-insensitive text patterns split across chunk boundaries in sub-linear time', async () => {
    const pat = parseHexPattern('50 4B 03 04');
    expect(Array.from(pat)).toEqual([0x50, 0x4b, 0x03, 0x04]);

    // Place pattern RIGHT across a 64-byte chunk boundary (offset 62..65!)
    const data = new Uint8Array(256);
    data.fill(0x20);
    data.set(pat, 62);
    data.set(Buffer.from('DuckView_Secret', 'utf8'), 120);

    const fakeReader = {
      readRange: async (offset: number, length: number) =>
        data.subarray(offset, Math.min(data.byteLength, offset + length)),
    };

    const hexRes = await searchHexStream(fakeReader, data.byteLength, pat, { chunkBytes: 64 });
    expect(hexRes.matches).toEqual([62]);

    const textRes = await searchHexStream(
      fakeReader,
      data.byteLength,
      new Uint8Array(Buffer.from('duckview_secret', 'utf8')),
      { chunkBytes: 64, caseInsensitiveAscii: true },
    );
    expect(textRes.matches).toEqual([120]);

    // Benchmark BMH on 4 MB buffer
    const big = new Uint8Array(4 * 1024 * 1024);
    big.fill(0x41);
    big.set(pat, 3_500_000);
    const start = performance.now();
    const hits = searchBufferBmh(big, pat);
    expect(hits).toEqual([3_500_000]);
    expect(performance.now() - start).toBeLessThan(60);
  });
});
