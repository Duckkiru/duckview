// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { buildSafeMarkdownExport, escapeMarkdownTableCell } from '../core/markdownExporter';
import type { SpreadsheetCell, SpreadsheetPayload } from '../core/protocol';
import { truncateCellText } from '../core/spreadsheetGuard';
import type { ParsedWorkbook } from './spreadsheetAdapter';

export async function parseParquetToWorkbook(
  bytes: Uint8Array,
  maxRows = 500,
): Promise<ParsedWorkbook> {
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const meta = parquetMetadata(arrayBuffer);
  const schemaCols = (meta.schema ?? [])
    .filter((s) => s.name && s.num_children === undefined)
    .map((s) => s.name);

  const totalEstimated = Number(meta.num_rows ?? 0);
  const rowObjects = await parquetReadObjects({
    file: arrayBuffer,
    rowStart: 0,
    rowEnd: Math.min(totalEstimated || maxRows, maxRows),
  });

  const colNames =
    schemaCols.length > 0
      ? schemaCols
      : rowObjects.length > 0
        ? Object.keys(rowObjects[0] as Record<string, unknown>)
        : [];

  const headerRow: SpreadsheetCell[] = colNames.map((name) => {
    const t = truncateCellText(name, 2000);
    return { value: t.value, fullLength: t.fullLength, truncated: t.truncated, type: 'string' };
  });

  const dataRows: SpreadsheetCell[][] = rowObjects.map((obj) => {
    const rec = obj as Record<string, unknown>;
    return colNames.map((col) => {
      const val = rec[col];
      if (val === null || val === undefined) {
        return { value: '', fullLength: 0, truncated: false, type: 'empty' };
      }
      const str = typeof val === 'bigint' ? val.toString() : val instanceof Date ? val.toISOString() : typeof val === 'object' ? JSON.stringify(val) : String(val);
      const t = truncateCellText(str, 2000);
      return {
        value: t.value,
        fullLength: t.fullLength,
        truncated: t.truncated,
        type: typeof val === 'number' || typeof val === 'bigint' ? 'number' : typeof val === 'boolean' ? 'boolean' : val instanceof Date ? 'date' : 'string',
      };
    });
  });

  const warnings: string[] = [];
  if (totalEstimated > maxRows) {
    warnings.push(`Parquet preview showing first ${maxRows} of ${totalEstimated.toLocaleString()} rows.`);
  }

  return {
    sheets: [{ name: 'Parquet', rows: [headerRow, ...dataRows], colCount: Math.max(1, colNames.length) }],
    warnings,
  };
}

export function buildParquetMarkdown(wb: ParsedWorkbook, fileName: string, sha256Short?: string): SpreadsheetPayload['markdownExport'] {
  const sheet = wb.sheets[0];
  if (!sheet || sheet.rows.length === 0) return undefined;
  const header = sheet.rows[0].map((c) => escapeMarkdownTableCell(c.value));
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...sheet.rows.slice(1, 51).map((r) => `| ${r.map((c) => escapeMarkdownTableCell(c.value)).join(' | ')} |`),
  ];
  return buildSafeMarkdownExport({
    fileName,
    format: 'parquet',
    sha256Short,
    bodyMarkdown: lines.join('\n'),
  });
}
