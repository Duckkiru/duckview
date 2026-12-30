// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import {
  evaluateFormula,
  invalidateFormulaGraph,
  recalculateDirtyCells,
  recalculateWorkbookFormulas,
} from '../core/formulaEngine';
import type { SpreadsheetCell, SpreadsheetMutation } from '../core/protocol';
import { truncateCellText } from '../core/spreadsheetGuard';
import { invalidateSheetSearchIndex, sortSheetRowsSchwartzian } from '../core/spreadsheetSearch';
import type { ParsedSheetData, ParsedWorkbook } from './spreadsheetAdapter';

function emptyCell(): SpreadsheetCell {
  return { value: '', fullLength: 0, truncated: false, type: 'empty' };
}

function makeEditedCell(rawValue: string, formula?: string, maxDisplayChars = 2000): SpreadsheetCell {
  if (formula && formula.trim()) {
    const cleanF = formula.trim().replace(/^=/, '');
    const t = truncateCellText(rawValue || `=${cleanF}`, maxDisplayChars);
    return { value: t.value, fullLength: t.fullLength, truncated: t.truncated, formula: cleanF, type: 'formula' };
  }
  if (rawValue === '') return emptyCell();
  const trimmed = rawValue.trim();
  const isNum = /^-?\d+(?:\.\d+)?$/.test(trimmed);
  const isBool = trimmed === 'TRUE' || trimmed === 'FALSE';
  const t = truncateCellText(rawValue, maxDisplayChars);
  return {
    value: t.value,
    fullLength: t.fullLength,
    truncated: t.truncated,
    type: isNum ? 'number' : isBool ? 'boolean' : 'string',
  };
}

export function cloneWorkbook(wb: ParsedWorkbook): ParsedWorkbook {
  return {
    encoding: wb.encoding,
    warnings: [...wb.warnings],
    sheets: wb.sheets.map((s) => ({
      name: s.name,
      colCount: s.colCount,
      merges: s.merges ? s.merges.map((m) => ({ ...m })) : undefined,
      rows: s.rows.map((r) => r.map((c) => ({ ...c }))),
    })),
  };
}

export function applySpreadsheetMutation(
  workbook: ParsedWorkbook,
  mut: SpreadsheetMutation,
  maxDisplayChars = 2000,
): { activeSheetIndex: number } {
  if (mut.op === 'addSheet') {
    const name = (mut.name || `Sheet ${workbook.sheets.length + 1}`).trim().slice(0, 31);
    const newSheet: ParsedSheetData = {
      name,
      colCount: 5,
      rows: Array.from({ length: 10 }, () => Array.from({ length: 5 }, emptyCell)),
    };
    workbook.sheets.push(newSheet);
    return { activeSheetIndex: workbook.sheets.length - 1 };
  }

  const sheet = workbook.sheets[mut.sheetIndex];
  if (!sheet) {
    return { activeSheetIndex: Math.max(0, workbook.sheets.length - 1) };
  }

  switch (mut.op) {
    case 'setCell': {
      if (mut.row < 0 || mut.col < 0) break;
      while (sheet.rows.length <= mut.row) sheet.rows.push([]);
      const row = sheet.rows[mut.row];
      while (row.length <= mut.col) row.push(emptyCell());
      const val = mut.value;
      const formula = mut.formula ?? (val.startsWith('=') ? val.slice(1) : undefined);
      if (formula) {
        const computed = evaluateFormula(formula, workbook, mut.sheetIndex);
        row[mut.col] = makeEditedCell(computed, formula, maxDisplayChars);
      } else {
        row[mut.col] = makeEditedCell(val, undefined, maxDisplayChars);
      }
      sheet.colCount = Math.max(sheet.colCount, mut.col + 1);
      invalidateSheetSearchIndex(sheet);
      recalculateDirtyCells(workbook, [{ sheetIndex: mut.sheetIndex, row: mut.row, col: mut.col }], maxDisplayChars);
      break;
    }

    case 'setRange': {
      if (!Array.isArray(mut.cells) || mut.cells.length === 0) break;
      const limit = Math.min(mut.cells.length, 10_000);
      const dirty: Array<{ sheetIndex: number; row: number; col: number }> = [];
      for (let i = 0; i < limit; i++) {
        const entry = mut.cells[i];
        if (!entry || entry.row < 0 || entry.col < 0) continue;
        while (sheet.rows.length <= entry.row) sheet.rows.push([]);
        const row = sheet.rows[entry.row];
        while (row.length <= entry.col) row.push(emptyCell());
        const val = entry.value ?? '';
        const formula = val.startsWith('=') ? val.slice(1) : undefined;
        if (formula) {
          const computed = evaluateFormula(formula, workbook, mut.sheetIndex);
          row[entry.col] = makeEditedCell(computed, formula, maxDisplayChars);
        } else {
          row[entry.col] = makeEditedCell(val, undefined, maxDisplayChars);
        }
        sheet.colCount = Math.max(sheet.colCount, entry.col + 1);
        dirty.push({ sheetIndex: mut.sheetIndex, row: entry.row, col: entry.col });
      }
      invalidateSheetSearchIndex(sheet);
      if (dirty.length > 0) {
        recalculateDirtyCells(workbook, dirty, maxDisplayChars);
      }
      break;
    }

    case 'recalculate': {
      recalculateWorkbookFormulas(workbook, maxDisplayChars);
      invalidateSheetSearchIndex(sheet);
      break;
    }

    case 'insertRow': {
      const idx = Math.max(0, Math.min(sheet.rows.length, mut.atRow));
      const cols = Math.max(1, sheet.colCount);
      sheet.rows.splice(idx, 0, Array.from({ length: cols }, emptyCell));
      invalidateSheetSearchIndex(sheet);
      invalidateFormulaGraph(workbook);
      break;
    }

    case 'deleteRow': {
      if (mut.atRow >= 0 && mut.atRow < sheet.rows.length) {
        sheet.rows.splice(mut.atRow, 1);
        invalidateSheetSearchIndex(sheet);
        invalidateFormulaGraph(workbook);
      }
      break;
    }

    case 'insertCol': {
      const col = Math.max(0, Math.min(sheet.colCount, mut.atCol));
      for (const row of sheet.rows) {
        while (row.length < col) row.push(emptyCell());
        row.splice(col, 0, emptyCell());
      }
      sheet.colCount = Math.max(sheet.colCount + 1, col + 1);
      invalidateSheetSearchIndex(sheet);
      invalidateFormulaGraph(workbook);
      break;
    }

    case 'deleteCol': {
      if (mut.atCol < 0 || mut.atCol >= sheet.colCount) break;
      for (const row of sheet.rows) {
        if (mut.atCol < row.length) row.splice(mut.atCol, 1);
      }
      sheet.colCount = Math.max(1, sheet.colCount - 1);
      invalidateSheetSearchIndex(sheet);
      invalidateFormulaGraph(workbook);
      break;
    }

    case 'renameSheet': {
      const trimmed = mut.name.trim().slice(0, 31);
      if (trimmed) {
        sheet.name = trimmed;
        invalidateFormulaGraph(workbook);
      }
      break;
    }

    case 'deleteSheet': {
      if (workbook.sheets.length > 1) {
        workbook.sheets.splice(mut.sheetIndex, 1);
        invalidateFormulaGraph(workbook);
        return { activeSheetIndex: Math.min(mut.sheetIndex, workbook.sheets.length - 1) };
      }
      break;
    }

    case 'sortCol': {
      if (sheet.rows.length <= 1) break;
      sheet.rows = sortSheetRowsSchwartzian(sheet.rows, mut.col, mut.asc);
      invalidateSheetSearchIndex(sheet);
      invalidateFormulaGraph(workbook);
      break;
    }

    case 'replaceAll': {
      if (!mut.find) break;
      const changed: Array<{ sheetIndex: number; row: number; col: number }> = [];
      for (let r = 0; r < sheet.rows.length; r++) {
        const row = sheet.rows[r];
        for (let c = 0; c < row.length; c++) {
          const cell = row[c];
          if (cell && cell.value.includes(mut.find)) {
            const nextVal = cell.value.split(mut.find).join(mut.replace);
            row[c] = makeEditedCell(nextVal, cell.formula, maxDisplayChars);
            changed.push({ sheetIndex: mut.sheetIndex, row: r, col: c });
          }
        }
      }
      if (changed.length > 0) {
        invalidateSheetSearchIndex(sheet);
        recalculateDirtyCells(workbook, changed, maxDisplayChars);
      }
      break;
    }
  }

  return { activeSheetIndex: mut.sheetIndex };
}
