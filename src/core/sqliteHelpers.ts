// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { buildSafeMarkdownExport, escapeMarkdownTableCell, escapeUntrustedMarkdownText } from './markdownExporter';
import type { SafeMarkdownExport } from './protocol';

export interface StripSqlOptions {
  /** Treat `# ...` as a line comment (MySQL / MariaDB style). Defaults to false. */
  allowHashComments?: boolean;
  /** Treat backslash (`\`) as an escape character inside quoted strings. Defaults to true. */
  allowBackslashEscapes?: boolean;
  /** Keep double-quoted identifiers (`"name"`) intact instead of blanking them out. Defaults to false. */
  preserveDoubleQuoted?: boolean;
  /** Keep backtick-quoted identifiers (`` `name` ``) intact instead of blanking them out. Defaults to true. */
  preserveBacktickQuoted?: boolean;
}

export interface ViewWritableOps {
  canInsert: boolean;
  canUpdate: boolean;
  canDelete: boolean;
}

export interface RowWhereClauseResult {
  clause: string;
  params: unknown[];
}

export interface ClientCellColumnInfo {
  name: string;
  type: string;
  notNull: boolean;
  hasDefault: boolean;
  isNullChecked?: boolean;
}

export interface BuildSafeDbTableMarkdownParams {
  fileName: string;
  tableName: string;
  columns: string[];
  rows: unknown[][];
  sha256Short?: string;
  maxRows?: number;
  format?: string;
}

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

function blankChar(ch: string): string {
  return ch === '\n' || ch === '\r' ? ch : ' ';
}

/**
 * Replaces SQL comments (`--`, optional `#`, `/* ... *\/`), single-quoted strings
 * (handling `''` and optional `\'` / `\\`), double-quoted strings/identifiers
 * (unless `preserveDoubleQuoted` is true), and optionally backtick-quoted identifiers
 * with spaces while preserving line breaks so keyword regexes never match inside
 * literals or comments.
 */
export function stripSqlCommentsAndStrings(sql: string, options: StripSqlOptions = {}): string {
  const allowHashComments = options.allowHashComments ?? false;
  const allowBackslashEscapes = options.allowBackslashEscapes ?? true;
  const preserveDoubleQuoted = options.preserveDoubleQuoted ?? false;
  const preserveBacktickQuoted = options.preserveBacktickQuoted ?? true;

  const out: string[] = new Array(sql.length);
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';

    // Line comment: -- ...
    if (ch === '-' && next === '-') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < sql.length && sql[i] !== '\n') {
        out[i] = blankChar(sql[i]);
        i++;
      }
      continue;
    }

    // MySQL line comment: # ...
    if (allowHashComments && ch === '#') {
      out[i++] = ' ';
      while (i < sql.length && sql[i] !== '\n') {
        out[i] = blankChar(sql[i]);
        i++;
      }
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < sql.length) {
        if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
          out[i++] = ' ';
          out[i++] = ' ';
          break;
        }
        out[i] = blankChar(sql[i]);
        i++;
      }
      continue;
    }

    // Single-quoted string literal
    if (ch === '\'') {
      out[i++] = ' ';
      while (i < sql.length) {
        const c = sql[i];
        if (allowBackslashEscapes && c === '\\' && i + 1 < sql.length) {
          out[i] = blankChar(sql[i]);
          out[i + 1] = blankChar(sql[i + 1]);
          i += 2;
          continue;
        }
        if (c === '\'') {
          if (i + 1 < sql.length && sql[i + 1] === '\'') {
            out[i++] = ' ';
            out[i++] = ' ';
            continue;
          }
          out[i++] = ' ';
          break;
        }
        out[i] = blankChar(c);
        i++;
      }
      continue;
    }

    // Double-quoted identifier / string literal
    if (ch === '"') {
      if (preserveDoubleQuoted) {
        out[i++] = ch;
        while (i < sql.length) {
          const c = sql[i];
          if (allowBackslashEscapes && c === '\\' && i + 1 < sql.length) {
            out[i] = sql[i];
            out[i + 1] = sql[i + 1];
            i += 2;
            continue;
          }
          out[i++] = c;
          if (c === '"') {
            if (i < sql.length && sql[i] === '"') {
              out[i++] = '"';
              continue;
            }
            break;
          }
        }
      } else {
        out[i++] = ' ';
        while (i < sql.length) {
          const c = sql[i];
          if (allowBackslashEscapes && c === '\\' && i + 1 < sql.length) {
            out[i] = blankChar(sql[i]);
            out[i + 1] = blankChar(sql[i + 1]);
            i += 2;
            continue;
          }
          if (c === '"') {
            if (i + 1 < sql.length && sql[i + 1] === '"') {
              out[i++] = ' ';
              out[i++] = ' ';
              continue;
            }
            out[i++] = ' ';
            break;
          }
          out[i] = blankChar(c);
          i++;
        }
      }
      continue;
    }

    // Backtick-quoted identifier
    if (ch === '`') {
      if (preserveBacktickQuoted) {
        out[i++] = ch;
        while (i < sql.length) {
          const c = sql[i];
          out[i++] = c;
          if (c === '`') {
            if (i < sql.length && sql[i] === '`') {
              out[i++] = '`';
              continue;
            }
            break;
          }
        }
      } else {
        out[i++] = ' ';
        while (i < sql.length) {
          const c = sql[i];
          if (c === '`') {
            if (i + 1 < sql.length && sql[i + 1] === '`') {
              out[i++] = ' ';
              out[i++] = ' ';
              continue;
            }
            out[i++] = ' ';
            break;
          }
          out[i] = blankChar(c);
          i++;
        }
      }
      continue;
    }

    out[i++] = ch;
  }

  return out.join('');
}

/**
 * Checks whether a SQLite `CREATE TABLE` DDL statement declares `WITHOUT ROWID`,
 * safely ignoring comments, string literals, and quoted identifiers.
 */
export function isWithoutRowidTable(createTableSql: string | null | undefined): boolean {
  if (!createTableSql) {
    return false;
  }
  const stripped = stripSqlCommentsAndStrings(createTableSql, {
    allowHashComments: false,
    allowBackslashEscapes: false,
    preserveDoubleQuoted: false,
    preserveBacktickQuoted: false,
  });

  // Only inspect table options after the balanced closing paren of the column definition list.
  const openIdx = stripped.indexOf('(');
  if (openIdx === -1) {
    return false;
  }
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < stripped.length; i++) {
    if (stripped[i] === '(') {
      depth++;
    } else if (stripped[i] === ')') {
      depth--;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx === -1) {
    return false;
  }
  const tail = stripped.slice(closeIdx + 1);
  return /\bWITHOUT\s+ROWID\b/i.test(tail);
}

/**
 * Quotes a SQLite / ANSI SQL identifier using double quotes, escaping internal `"` as `""`.
 */
export function quoteSqlIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Detects which write operations a SQLite VIEW supports via `INSTEAD OF` triggers.
 */
export function getViewWritableOps(
  viewName: string,
  triggers: Array<{ tbl_name: string; sql: string | null }>,
): ViewWritableOps {
  const ops: ViewWritableOps = {
    canInsert: false,
    canUpdate: false,
    canDelete: false,
  };
  const target = viewName.toLowerCase();

  for (const trigger of triggers) {
    if (!trigger.sql || trigger.tbl_name.toLowerCase() !== target) {
      continue;
    }
    const stripped = stripSqlCommentsAndStrings(trigger.sql, {
      allowHashComments: false,
      allowBackslashEscapes: false,
      preserveDoubleQuoted: false,
      preserveBacktickQuoted: false,
    });
    const beginIdx = stripped.search(/\bBEGIN\b/i);
    const header = beginIdx === -1 ? stripped : stripped.slice(0, beginIdx);
    const match = header.match(/\bINSTEAD\s+OF\s+(INSERT|UPDATE|DELETE)\b/i);
    if (!match) {
      continue;
    }
    const event = match[1].toUpperCase();
    if (event === 'INSERT') ops.canInsert = true;
    else if (event === 'UPDATE') ops.canUpdate = true;
    else if (event === 'DELETE') ops.canDelete = true;
  }

  return ops;
}

/**
 * Builds a parameterized `WHERE` clause identifying a single SQLite row.
 * - Regular tables ALWAYS use `rowid = ?` to prevent mutating duplicate rows.
 * - `WITHOUT ROWID` tables use explicit PK columns with `IS ?` so `NULL IS NULL` matches.
 */
export function buildRowWhereClause(params: {
  isWithoutRowid: boolean;
  pkColumns: string[];
  rowid?: unknown;
  pkValues?: Record<string, unknown>;
}): RowWhereClauseResult {
  if (!params.isWithoutRowid) {
    if (params.rowid === undefined || params.rowid === null) {
      throw new Error('Thiếu giá trị rowid cho bảng thông thường.');
    }
    return {
      clause: 'rowid = ?',
      params: [params.rowid],
    };
  }

  if (params.pkColumns.length === 0) {
    throw new Error('Bảng WITHOUT ROWID bắt buộc có cột PRIMARY KEY.');
  }
  if (!params.pkValues) {
    throw new Error('Thiếu giá trị khóa chính (pkValues) cho bảng WITHOUT ROWID.');
  }

  const parts: string[] = [];
  const outParams: unknown[] = [];
  for (const col of params.pkColumns) {
    if (!Object.prototype.hasOwnProperty.call(params.pkValues, col)) {
      throw new Error(`Thiếu giá trị khóa chính cho cột "${col}".`);
    }
    const val = params.pkValues[col];
    if (val === undefined) {
      throw new Error(`Giá trị khóa chính của cột "${col}" không được là undefined.`);
    }
    parts.push(`${quoteSqlIdent(col)} IS ?`);
    outParams.push(val);
  }

  return {
    clause: parts.join(' AND '),
    params: outParams,
  };
}

/**
 * Client-side validation for SQLite cell edits/inserts.
 * Returns a Vietnamese error message when invalid, or `null` when valid.
 */
export function validateClientCellValue(raw: string, col: ClientCellColumnInfo): string | null {
  if (col.isNullChecked) {
    if (col.notNull && !col.hasDefault) {
      return `Cột "${col.name}" không cho phép giá trị NULL (NOT NULL).`;
    }
    return null;
  }

  const upperType = col.type.trim().toUpperCase();
  const isInteger = /\b(?:INT|INTEGER|TINYINT|SMALLINT|MEDIUMINT|BIGINT|INT2|INT8)\b/.test(upperType);
  const isReal = /\b(?:REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL)\b/.test(upperType);

  if (isInteger) {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (col.notNull && !col.hasDefault) {
        return `Cột "${col.name}" không được để trống (NOT NULL).`;
      }
      if (col.hasDefault) {
        return null;
      }
      return `Cột "${col.name}" kiểu INTEGER không hợp lệ (hãy chọn NULL nếu muốn để trống).`;
    }
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return `Cột "${col.name}" phải là số nguyên hợp lệ (${col.type}).`;
    }
    try {
      const parsed = BigInt(trimmed);
      if (parsed < INT64_MIN || parsed > INT64_MAX) {
        return `Cột "${col.name}" vượt quá phạm vi số nguyên 64-bit (INTEGER).`;
      }
    } catch {
      return `Cột "${col.name}" phải là số nguyên hợp lệ (${col.type}).`;
    }
    return null;
  }

  if (isReal) {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (col.notNull && !col.hasDefault) {
        return `Cột "${col.name}" không được để trống (NOT NULL).`;
      }
      if (col.hasDefault) {
        return null;
      }
      return `Cột "${col.name}" kiểu số không hợp lệ (hãy chọn NULL nếu muốn để trống).`;
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      return `Cột "${col.name}" phải là số thực hợp lệ (${col.type}).`;
    }
    if (!Number.isFinite(Number(trimmed))) {
      return `Cột "${col.name}" phải là số thực hữu hạn hợp lệ (${col.type}).`;
    }
    return null;
  }

  return null;
}

function formatDbCellForMarkdown(value: unknown): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (value instanceof Uint8Array) {
    return `[BLOB ${value.byteLength} bytes]`;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '[Object]';
    }
  }
  return String(value);
}

/**
 * Exports database table rows as a fenced Safe Markdown table using `buildSafeMarkdownExport`
 * and `escapeMarkdownTableCell` to mitigate indirect prompt injection.
 */
export function buildSafeDbTableMarkdown(params: BuildSafeDbTableMarkdownParams): SafeMarkdownExport {
  const maxRows = Math.max(1, params.maxRows ?? 200);
  const slicedRows = params.rows.slice(0, maxRows);
  const headers = params.columns.map((c) => escapeMarkdownTableCell(c));

  const lines: string[] = [
    `### Table: ${escapeUntrustedMarkdownText(params.tableName)}`,
    '',
  ];

  if (headers.length > 0) {
    lines.push(`| ${headers.join(' | ')} |`);
    lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
    for (const row of slicedRows) {
      const cells = headers.map((_, idx) => escapeMarkdownTableCell(formatDbCellForMarkdown(row[idx])));
      lines.push(`| ${cells.join(' | ')} |`);
    }
  } else {
    lines.push('_(Không có cột nào)_');
  }

  if (params.rows.length > maxRows) {
    lines.push('');
    lines.push(`_Đã giới hạn ${maxRows} / ${params.rows.length} dòng._`);
  }

  return buildSafeMarkdownExport({
    fileName: params.fileName,
    format: params.format ?? 'SQLite',
    sha256Short: params.sha256Short,
    bodyMarkdown: lines.join('\n'),
  });
}
