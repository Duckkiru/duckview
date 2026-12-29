// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import {
  safeUnzipEntries,
  DEFAULT_ARCHIVE_LIMITS,
  type ArchiveGuardLimits,
} from '../core/archiveGuard';
import { detectAndDecodeBuffer } from '../core/encodingDetector';
import { buildSafeMarkdownExport, escapeMarkdownTableCell } from '../core/markdownExporter';
import { extractStylesInfo, formatExcelNumber, type ParsedStylesInfo } from '../core/numberFormat';
import type {
  SpreadsheetCell,
  SpreadsheetMergeRange,
  SpreadsheetPayload,
  SpreadsheetSheetSummary,
} from '../core/protocol';
import { parseSafeXmlBytes, validatePackageXmlEntries } from '../core/safeXmlLoader';
import {
  DEFAULT_SPREADSHEET_LIMITS,
  SpreadsheetStringBudget,
  assertSafeMergeSpan,
  truncateCellText,
  type SpreadsheetGuardLimits,
} from '../core/spreadsheetGuard';

export interface ParsedSheetData {
  name: string;
  rows: SpreadsheetCell[][];
  colCount: number;
  merges?: SpreadsheetMergeRange[];
}

export interface ParsedWorkbook {
  sheets: ParsedSheetData[];
  encoding?: string;
  warnings: string[];
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function extractTextFromNode(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractTextFromNode).join('');
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if ('#text' in obj) {
      return extractTextFromNode(obj['#text']);
    }
    if ('t' in obj) {
      return extractTextFromNode(obj.t);
    }
    if ('r' in obj) {
      return asArray(obj.r).map(extractTextFromNode).join('');
    }
    let out = '';
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('@_')) continue;
      out += extractTextFromNode(v);
    }
    return out;
  }
  return '';
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function parseCellRange(range: string): [number, number, number, number] | null {
  const parts = range.split(':');
  if (parts.length !== 2) return null;
  const m1 = parts[0].match(/^([A-Za-z]+)(\d+)$/);
  const m2 = parts[1].match(/^([A-Za-z]+)(\d+)$/);
  if (!m1 || !m2) return null;
  return [
    parseInt(m1[2], 10),
    colRefToIndex(m1[1]),
    parseInt(m2[2], 10),
    colRefToIndex(m2[1]),
  ];
}

function makeCell(
  rawValue: string,
  type: SpreadsheetCell['type'],
  budget: SpreadsheetStringBudget,
  maxCellChars: number,
  formula?: string,
): SpreadsheetCell {
  budget.consume(rawValue);
  if (formula) budget.consume(formula);
  const trunc = truncateCellText(rawValue, maxCellChars);
  return {
    value: trunc.value,
    fullLength: trunc.fullLength,
    truncated: trunc.truncated,
    formula,
    type,
  };
}

export function parseXlsxWorkbook(
  bytes: Uint8Array,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
  sheetLimits: SpreadsheetGuardLimits = DEFAULT_SPREADSHEET_LIMITS,
): ParsedWorkbook {
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  // Mandatory XML guard across all XML/RELS parts inside OOXML container
  validatePackageXmlEntries(files);

  const warnings: string[] = [];
  const budget = new SpreadsheetStringBudget(sheetLimits.maxTotalExpandedStringBytes);

  // 1. Parse sharedStrings.xml if present
  const sharedStrings: string[] = [];
  const ssBytes = files['xl/sharedStrings.xml'];
  if (ssBytes) {
    const { parsed } = parseSafeXmlBytes<{ sst?: { si?: unknown } }>(ssBytes);
    const items = asArray(parsed.sst?.si);
    for (const si of items) {
      const text = extractTextFromNode(si);
      budget.consume(text);
      sharedStrings.push(text);
    }
  }

  // 1b. Parse styles.xml for date / number / percentage / currency formatting
  let stylesInfo: ParsedStylesInfo | undefined;
  const stylesBytes = files['xl/styles.xml'];
  if (stylesBytes) {
    try {
      const { parsed } = parseSafeXmlBytes<Record<string, unknown>>(stylesBytes);
      stylesInfo = extractStylesInfo(parsed);
    } catch {
      stylesInfo = undefined;
    }
  }

  // 2. Map relationship IDs -> worksheet paths
  const relMap = new Map<string, string>();
  const relsBytes = files['xl/_rels/workbook.xml.rels'];
  if (relsBytes) {
    const { parsed } = parseSafeXmlBytes<{
      Relationships?: { Relationship?: unknown };
    }>(relsBytes);
    for (const rel of asArray(parsed.Relationships?.Relationship)) {
      const r = rel as Record<string, string>;
      if (r['@_Id'] && r['@_Target']) {
        const target = r['@_Target'].replace(/^\/+/, '');
        relMap.set(r['@_Id'], target.startsWith('xl/') ? target : `xl/${target}`);
      }
    }
  }

  // 3. Parse workbook.xml for sheet names and order
  const sheetTargets: Array<{ name: string; path: string }> = [];
  const wbBytes = files['xl/workbook.xml'];
  if (wbBytes) {
    const { parsed } = parseSafeXmlBytes<{
      workbook?: { sheets?: { sheet?: unknown } };
    }>(wbBytes);
    for (const s of asArray(parsed.workbook?.sheets?.sheet)) {
      const rec = s as Record<string, string>;
      const name = rec['@_name'] || `Sheet ${sheetTargets.length + 1}`;
      const rId = rec['@_r:id'] || rec['@_id'];
      const target = (rId && relMap.get(rId)) || `xl/worksheets/sheet${sheetTargets.length + 1}.xml`;
      sheetTargets.push({ name, path: target });
    }
  }

  if (sheetTargets.length === 0) {
    const fallbackPaths = Object.keys(files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    fallbackPaths.forEach((p, idx) => sheetTargets.push({ name: `Sheet ${idx + 1}`, path: p }));
  }

  // 4. Parse each worksheet (no formula recalculation — cached value + formula text only)
  const sheets: ParsedSheetData[] = [];
  for (const target of sheetTargets) {
    const sheetBytes = files[target.path];
    if (!sheetBytes) continue;

    const { parsed } = parseSafeXmlBytes<{
      worksheet?: {
        mergeCells?: { mergeCell?: unknown };
        sheetData?: { row?: unknown };
      };
    }>(sheetBytes);

    // Guard against merged cell span bombs & preserve safe merge ranges for rendering
    const merges: SpreadsheetMergeRange[] = [];
    for (const mc of asArray(parsed.worksheet?.mergeCells?.mergeCell)) {
      const ref = (mc as Record<string, string>)['@_ref'];
      if (ref) {
        const coords = parseCellRange(ref);
        if (coords) {
          assertSafeMergeSpan(coords[0], coords[1], coords[2], coords[3], sheetLimits.maxMergedCellSpan);
          merges.push({
            sRow: coords[0] - 1,
            sCol: coords[1],
            eRow: coords[2] - 1,
            eCol: coords[3],
          });
        }
      }
    }

    const xmlRows = asArray(parsed.worksheet?.sheetData?.row);
    const rows: SpreadsheetCell[][] = [];
    let maxColCount = 0;

    if (xmlRows.length > sheetLimits.maxRowsPerSheet) {
      warnings.push(
        `Sheet "${target.name}" has ${xmlRows.length} rows; truncated to ${sheetLimits.maxRowsPerSheet} rows.`,
      );
    }

    const rowLimit = Math.min(xmlRows.length, sheetLimits.maxRowsPerSheet);
    for (let rIdx = 0; rIdx < rowLimit; rIdx++) {
      const rowObj = xmlRows[rIdx] as Record<string, unknown>;
      const xmlCells = asArray(rowObj.c);
      const rowCells: SpreadsheetCell[] = [];
      let fallbackCol = 0;

      for (const c of xmlCells) {
        const cellObj = c as Record<string, unknown>;
        const ref = typeof cellObj['@_r'] === 'string' ? cellObj['@_r'] : '';
        const colIdx = ref ? colRefToIndex(ref) : fallbackCol;
        fallbackCol = colIdx + 1;
        if (colIdx >= sheetLimits.maxColsPerSheet) continue;

        while (rowCells.length < colIdx) {
          rowCells.push({ value: '', fullLength: 0, truncated: false, type: 'empty' });
        }

        const cellTypeAttr = typeof cellObj['@_t'] === 'string' ? cellObj['@_t'] : '';
        const styleIdx =
          cellObj['@_s'] !== undefined ? parseInt(String(cellObj['@_s']), 10) : undefined;
        const formulaText = cellObj.f !== undefined ? extractTextFromNode(cellObj.f) : undefined;
        const rawV = cellObj.v !== undefined ? extractTextFromNode(cellObj.v) : '';

        let displayValue = '';
        let resolvedType: SpreadsheetCell['type'] = 'empty';

        if (cellTypeAttr === 's') {
          const ssIdx = parseInt(rawV, 10);
          displayValue = Number.isFinite(ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.length ? sharedStrings[ssIdx] : '';
          resolvedType = 'string';
        } else if (cellTypeAttr === 'inlineStr') {
          displayValue = extractTextFromNode(cellObj.is);
          resolvedType = 'string';
        } else if (cellTypeAttr === 'b') {
          displayValue = rawV === '1' ? 'TRUE' : 'FALSE';
          resolvedType = 'boolean';
        } else if (cellTypeAttr === 'str' || cellTypeAttr === 'e') {
          displayValue = rawV;
          resolvedType = formulaText ? 'formula' : 'string';
        } else if (rawV !== '') {
          const numVal = Number(rawV);
          if (Number.isFinite(numVal) && styleIdx !== undefined && stylesInfo) {
            const fmt = formatExcelNumber(numVal, styleIdx, stylesInfo);
            displayValue = fmt.text;
            resolvedType = formulaText ? 'formula' : fmt.isDate ? 'date' : 'number';
          } else {
            displayValue = rawV;
            resolvedType = formulaText ? 'formula' : 'number';
          }
        } else if (formulaText) {
          displayValue = `=${formulaText}`;
          resolvedType = 'formula';
        }

        rowCells[colIdx] = makeCell(
          displayValue,
          resolvedType,
          budget,
          sheetLimits.maxCellDisplayChars,
          formulaText,
        );
      }

      maxColCount = Math.max(maxColCount, rowCells.length);
      rows.push(rowCells);
    }

    sheets.push({
      name: target.name,
      rows,
      colCount: maxColCount,
      merges: merges.length > 0 ? merges : undefined,
    });
  }

  return { sheets, warnings };
}

export function parseOdsWorkbook(
  bytes: Uint8Array,
  archiveLimits: ArchiveGuardLimits = DEFAULT_ARCHIVE_LIMITS,
  sheetLimits: SpreadsheetGuardLimits = DEFAULT_SPREADSHEET_LIMITS,
): ParsedWorkbook {
  const { files } = safeUnzipEntries(bytes, archiveLimits);
  validatePackageXmlEntries(files);

  const warnings: string[] = [];
  const budget = new SpreadsheetStringBudget(sheetLimits.maxTotalExpandedStringBytes);
  const contentBytes = files['content.xml'];
  if (!contentBytes) {
    return { sheets: [], warnings: ['ODS archive missing content.xml.'] };
  }

  const { parsed } = parseSafeXmlBytes<{
    'office:document-content'?: {
      'office:body'?: {
        'office:spreadsheet'?: {
          'table:table'?: unknown;
        };
      };
    };
  }>(contentBytes);

  const tables = asArray(
    parsed['office:document-content']?.['office:body']?.['office:spreadsheet']?.['table:table'],
  );

  const sheets: ParsedSheetData[] = [];
  for (let tIdx = 0; tIdx < tables.length; tIdx++) {
    const tbl = tables[tIdx] as Record<string, unknown>;
    const name = typeof tbl['@_table:name'] === 'string' ? tbl['@_table:name'] : `Sheet ${tIdx + 1}`;
    const xmlRows = asArray(tbl['table:table-row']);
    const rows: SpreadsheetCell[][] = [];
    let maxCol = 0;

    for (const r of xmlRows.slice(0, sheetLimits.maxRowsPerSheet)) {
      const rObj = r as Record<string, unknown>;
      const xmlCells = asArray(rObj['table:table-cell']);
      const rowCells: SpreadsheetCell[] = [];

      for (const c of xmlCells) {
        const cObj = c as Record<string, unknown>;
        const repeat = Math.min(
          64,
          Math.max(1, parseInt(String(cObj['@_table:number-columns-repeated'] ?? '1'), 10) || 1),
        );
        const text = extractTextFromNode(cObj['text:p'] ?? cObj['@_office:value'] ?? '');
        const formula = typeof cObj['@_table:formula'] === 'string' ? cObj['@_table:formula'] : undefined;

        for (let k = 0; k < repeat && rowCells.length < sheetLimits.maxColsPerSheet; k++) {
          if (text === '' && !formula) {
            rowCells.push({ value: '', fullLength: 0, truncated: false, type: 'empty' });
          } else {
            rowCells.push(
              makeCell(text, formula ? 'formula' : 'string', budget, sheetLimits.maxCellDisplayChars, formula),
            );
          }
        }
      }

      // Trim trailing empty cells
      while (rowCells.length > 0 && rowCells[rowCells.length - 1].type === 'empty') {
        rowCells.pop();
      }
      if (rowCells.length > 0 || rows.length < 50) {
        maxCol = Math.max(maxCol, rowCells.length);
        rows.push(rowCells);
      }
    }

    sheets.push({ name, rows, colCount: maxCol });
  }

  return { sheets, warnings };
}

export function parseDelimitedWorkbook(
  bytes: Uint8Array,
  extension: string,
  overrideEncoding?: string,
  sheetLimits: SpreadsheetGuardLimits = DEFAULT_SPREADSHEET_LIMITS,
): ParsedWorkbook {
  const decoded = detectAndDecodeBuffer(bytes, overrideEncoding);
  const text = decoded.text;
  const warnings: string[] = [];
  const budget = new SpreadsheetStringBudget(sheetLimits.maxTotalExpandedStringBytes);

  // Detect delimiter
  let delimiter = ',';
  if (extension === '.tsv') {
    delimiter = '\t';
  } else {
    const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
    const tabCount = (firstLine.match(/\t/g) ?? []).length;
    const semiCount = (firstLine.match(/;/g) ?? []).length;
    const commaCount = (firstLine.match(/,/g) ?? []).length;
    if (tabCount > commaCount && tabCount >= semiCount) delimiter = '\t';
    else if (semiCount > commaCount) delimiter = ';';
  }

  const rows: SpreadsheetCell[][] = [];
  let currentRow: SpreadsheetCell[] = [];
  let field = '';
  let inQuotes = false;
  let maxCols = 0;

  const pushField = () => {
    if (currentRow.length < sheetLimits.maxColsPerSheet) {
      const trimmed = field;
      if (trimmed === '') {
        currentRow.push({ value: '', fullLength: 0, truncated: false, type: 'empty' });
      } else {
        const isNum = /^-?\d+(?:\.\d+)?$/.test(trimmed.trim());
        currentRow.push(
          makeCell(trimmed, isNum ? 'number' : 'string', budget, sheetLimits.maxCellDisplayChars),
        );
      }
    }
    field = '';
  };

  const pushRow = () => {
    if (rows.length < sheetLimits.maxRowsPerSheet) {
      maxCols = Math.max(maxCols, currentRow.length);
      rows.push(currentRow);
    }
    currentRow = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      pushField();
      pushRow();
    } else if (ch === '\n') {
      pushField();
      pushRow();
    } else {
      field += ch;
    }

    if (rows.length >= sheetLimits.maxRowsPerSheet) {
      warnings.push(`Delimited file exceeded ${sheetLimits.maxRowsPerSheet} rows and was truncated.`);
      break;
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    pushField();
    pushRow();
  }

  return {
    sheets: [{ name: extension === '.tsv' ? 'TSV' : 'CSV', rows, colCount: maxCols }],
    encoding: decoded.encoding,
    warnings,
  };
}

export function buildSpreadsheetMarkdown(
  workbook: ParsedWorkbook,
  fileName: string,
  sha256Short?: string,
  maxRowsPerSheet = 200,
): ReturnType<typeof buildSafeMarkdownExport> {
  const sections: string[] = [];
  for (const sheet of workbook.sheets) {
    sections.push(`## Sheet: ${escapeMarkdownTableCell(sheet.name)} (${sheet.rows.length} rows)`);
    if (sheet.rows.length === 0) {
      sections.push('_(empty sheet)_');
      continue;
    }
    const colCount = Math.max(1, Math.min(sheet.colCount, 50));
    const headerRow = sheet.rows[0] ?? [];
    const headerCells = Array.from({ length: colCount }, (_, i) =>
      escapeMarkdownTableCell(headerRow[i]?.value || `Col ${i + 1}`),
    );
    sections.push(`| ${headerCells.join(' | ')} |`);
    sections.push(`| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`);

    const limit = Math.min(sheet.rows.length, maxRowsPerSheet);
    for (let r = 1; r < limit; r++) {
      const row = sheet.rows[r] ?? [];
      const cells = Array.from({ length: colCount }, (_, i) =>
        escapeMarkdownTableCell(row[i]?.value ?? ''),
      );
      sections.push(`| ${cells.join(' | ')} |`);
    }
    if (sheet.rows.length > maxRowsPerSheet) {
      sections.push(`_... (${sheet.rows.length - maxRowsPerSheet} more rows omitted from Markdown export)_`);
    }
    sections.push('');
  }

  return buildSafeMarkdownExport({
    fileName,
    format: 'spreadsheet',
    sha256Short,
    bodyMarkdown: sections.join('\n'),
  });
}

export function createSpreadsheetPayload(
  workbook: ParsedWorkbook,
  fileName: string,
  sha256Short?: string,
  initialPageSize = 200,
): SpreadsheetPayload {
  const sheets: SpreadsheetSheetSummary[] = workbook.sheets.map((s) => ({
    name: s.name,
    rowCount: s.rows.length,
    colCount: s.colCount,
  }));
  const firstSheet = workbook.sheets[0];
  return {
    kind: 'spreadsheet',
    sheets,
    activeSheetIndex: 0,
    rows: firstSheet ? firstSheet.rows.slice(0, initialPageSize) : [],
    merges: firstSheet?.merges,
    totalRows: firstSheet ? firstSheet.rows.length : 0,
    startRow: 0,
    encoding: workbook.encoding,
    warnings: workbook.warnings,
    markdownExport: buildSpreadsheetMarkdown(workbook, fileName, sha256Short),
  };
}
