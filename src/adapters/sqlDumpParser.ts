// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { detectAndDecodeBuffer } from '../core/encodingDetector';
import { buildSafeMarkdownExport, escapeMarkdownTableCell, escapeUntrustedMarkdownText } from '../core/markdownExporter';
import type { SafeMarkdownExport, SqlDumpCharSpan, SqlDumpRowSpan } from '../core/protocol';
import { isWithoutRowidTable, stripSqlCommentsAndStrings } from '../core/sqliteHelpers';

export type SqlDumpDialect = 'mysql-mariadb' | 'sqlite' | 'postgresql' | 'unknown';

export interface SqlDumpColumn {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  autoIncrement: boolean;
  unique: boolean;
  primaryKey: boolean;
  comment?: string;
}

export interface SqlDumpForeignKey {
  name?: string;
  columns: string[];
  refTable: string;
  refColumns: string[];
  onDelete?: string;
  onUpdate?: string;
}

export interface SqlDumpTable {
  name: string;
  columns: SqlDumpColumn[];
  primaryKey: string[];
  foreignKeys: SqlDumpForeignKey[];
  withoutRowid: boolean;
  engine?: string;
  charset?: string;
  rawDdl: string;
  ddlSpan?: SqlDumpCharSpan;
  lastInsertEnd?: number;
  sampleRows: unknown[][];
  sampleRowSpans?: SqlDumpRowSpan[];
  sampleColumns: string[];
  totalInsertedRowsSeen: number;
  sampleTruncated: boolean;
}

export interface SqlDumpView {
  name: string;
  rawDdl: string;
}

export interface SqlDumpTrigger {
  name: string;
  tableName: string;
  timing?: string;
  event?: string;
  rawDdl: string;
}

export interface SqlDumpIndex {
  name: string;
  tableName: string;
  columns: string[];
  unique: boolean;
  source: 'create-index' | 'alter-table' | 'create-table';
  rawDdl?: string;
}

export interface SqlDumpPayload {
  kind: 'sqlDump';
  fileName: string;
  dialect: SqlDumpDialect;
  dialectNote: string;
  serverVersion?: string;
  dumpToolVersion?: string;
  charset?: string;
  databaseName?: string;
  encoding?: string;
  tables: SqlDumpTable[];
  views: SqlDumpView[];
  triggers: SqlDumpTrigger[];
  indexes: SqlDumpIndex[];
  warnings: string[];
  scanTruncated: boolean;
  totalBytesScanned: number;
  statementCount: number;
  rawSourcePreview?: string;
  rawSourceEditable?: boolean;
  markdownExport?: SafeMarkdownExport;
}

const MAX_SCAN_CHARS = 8 * 1024 * 1024;
const MAX_EDITABLE_SQL_CHARS = 2 * 1024 * 1024;
const MAX_STATEMENTS = 50_000;
const MAX_TABLES = 500;
const MAX_VIEWS = 200;
const MAX_TRIGGERS = 200;
const MAX_INDEXES = 1_000;
const MAX_RAW_DDL_CHARS = 16_384;
const MAX_SAMPLE_ROWS_PER_TABLE = 200;
const MAX_CELL_CHARS = 2_000;
const MAX_INSERT_ROWS_COUNTED = 1_000_000;

interface HeaderInfo {
  dialect: SqlDumpDialect;
  serverVersion?: string;
  dumpToolVersion?: string;
  charset?: string;
  databaseName?: string;
  postgresDetected: boolean;
}

function truncateDdl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= MAX_RAW_DDL_CHARS) {
    return trimmed;
  }
  return trimmed.slice(0, MAX_RAW_DDL_CHARS) + '\n-- ... [DDL truncated]';
}

function unquoteIdent(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('`') && trimmed.endsWith('`')) {
      return trimmed.slice(1, -1).replaceAll('``', '`');
    }
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replaceAll('""', '"');
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function extractObjectName(rawQualified: string): string {
  const trimmed = rawQualified.trim();
  const parts: string[] = [];
  let i = 0;
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i])) i++;
    if (i >= trimmed.length) break;
    const ch = trimmed[i];
    if (ch === '`' || ch === '"' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      let j = i + 1;
      while (j < trimmed.length) {
        if (trimmed[j] === close) {
          if (close !== ']' && trimmed[j + 1] === close) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      parts.push(trimmed.slice(i, j));
      i = j;
    } else {
      let j = i;
      while (j < trimmed.length && trimmed[j] !== '.' && !/\s/.test(trimmed[j])) j++;
      parts.push(trimmed.slice(i, j));
      i = j;
    }
    while (i < trimmed.length && /\s/.test(trimmed[i])) i++;
    if (trimmed[i] === '.') i++;
  }
  return parts.length > 0 ? unquoteIdent(parts[parts.length - 1]) : unquoteIdent(trimmed);
}

function detectHeaderInfo(sql: string): HeaderInfo {
  const head = sql.slice(0, 32_768);
  let mysqlScore = 0;
  let sqliteScore = 0;
  let pgScore = 0;
  let postgresDetected = false;
  let serverVersion: string | undefined;
  let dumpToolVersion: string | undefined;
  let charset: string | undefined;
  let databaseName: string | undefined;

  if (/PostgreSQL\s+database\s+dump|\bpg_dump\b|SET\s+statement_timeout\s*=/i.test(head)) {
    postgresDetected = true;
    pgScore += 5;
  }
  const pgVerMatch = head.match(/--\s*Dumped\s+from\s+database\s+version\s+([0-9][0-9A-Za-z._-]*)/i);
  if (pgVerMatch) {
    postgresDetected = true;
    pgScore += 4;
    serverVersion = `PostgreSQL ${pgVerMatch[1]}`;
  }
  const pgDumpToolMatch = head.match(/--\s*Dumped\s+by\s+pg_dump\s+version\s+([0-9][0-9A-Za-z._-]*)/i);
  if (pgDumpToolMatch) {
    postgresDetected = true;
    pgScore += 3;
    dumpToolVersion = `pg_dump ${pgDumpToolMatch[1]}`;
  }
  if (/\bSET\s+client_encoding\s*=\s*['"]([^'"]+)['"]/i.test(head)) {
    const encMatch = head.match(/\bSET\s+client_encoding\s*=\s*['"]([^'"]+)['"]/i);
    if (encMatch) charset = encMatch[1];
    pgScore += 2;
  }
  if (/\bCOPY\s+\S+\s*\([^)]*\)\s*FROM\s+stdin\s*;/i.test(head) || /\b(?:BIG|SMALL)?SERIAL\b/i.test(head) || /\bALTER\s+TABLE\s+ONLY\b/i.test(head)) {
    pgScore += 3;
  }

  const phpMyAdminMatch = head.match(/phpMyAdmin\s+SQL\s+Dump(?:\s+--\s*version\s+|\s+version\s+|\s+)([0-9][0-9A-Za-z._-]*)/i)
    ?? head.match(/phpMyAdmin\s+SQL\s+Dump[\s\S]{0,200}?--\s*version\s+([0-9][0-9A-Za-z._-]*)/i);
  if (/phpMyAdmin\s+SQL\s+Dump/i.test(head)) {
    mysqlScore += 4;
    dumpToolVersion = phpMyAdminMatch?.[1]
      ? `phpMyAdmin SQL Dump ${phpMyAdminMatch[1]}`
      : 'phpMyAdmin SQL Dump';
  }

  const serverVerLine = head.match(/--\s*Server\s+version:\s*([^\r\n]+)/i);
  if (serverVerLine) {
    const rawVer = serverVerLine[1].trim();
    if (/mariadb/i.test(rawVer)) {
      mysqlScore += 4;
      const numMatch = rawVer.match(/([0-9]+\.[0-9]+(?:\.[0-9]+)?)/);
      serverVersion = numMatch ? `MariaDB ${numMatch[1]}` : `MariaDB (${rawVer})`;
    } else if (/mysql/i.test(rawVer)) {
      mysqlScore += 4;
      const numMatch = rawVer.match(/([0-9]+\.[0-9]+(?:\.[0-9]+)?)/);
      serverVersion = numMatch ? `MySQL ${numMatch[1]}` : `MySQL (${rawVer})`;
    } else {
      mysqlScore += 2;
      const numMatch = rawVer.match(/([0-9]+\.[0-9]+(?:\.[0-9]+)?)/);
      serverVersion = numMatch ? `MySQL/MariaDB ${numMatch[1]}` : rawVer;
    }
  }

  if (!serverVersion) {
    const mysqlDumpMatch = head.match(/--\s*MySQL\s+dump\s+[0-9.]+(?:\s+Distrib\s+([0-9][0-9A-Za-z._-]*))?/i);
    if (mysqlDumpMatch) {
      mysqlScore += 4;
      serverVersion = mysqlDumpMatch[1]
        ? `MySQL ${mysqlDumpMatch[1]}`
        : 'MySQL';
    }
  }

  if (!serverVersion) {
    const sqliteVerMatch = head.match(/SQLite(?:\s+version|\s+format)?\s+([0-9][0-9A-Za-z._-]*)/i);
    if (sqliteVerMatch) {
      sqliteScore += 4;
      serverVersion = `SQLite ${sqliteVerMatch[1]}`;
    } else if (/--\s*.*sqlite|\bsqlite3\b/i.test(head)) {
      sqliteScore += 3;
      serverVersion = 'SQLite';
    }
  }

  if (/\/\*!\d{5}\s+SET\s+/i.test(head) || /\bSET\s+SQL_MODE\s*=/i.test(head) || /\bENGINE\s*=\s*(?:InnoDB|MyISAM|Aria|MEMORY)\b/i.test(head)) {
    mysqlScore += 3;
  }
  if (/\bAUTO_INCREMENT\b/i.test(head) || /\bDEFAULT\s+CHARSET\s*=/i.test(head)) {
    mysqlScore += 2;
  }
  if (/\bPRAGMA\s+(?:foreign_keys|journal_mode|encoding|user_version)\b/i.test(head) || /\bWITHOUT\s+ROWID\b/i.test(head) || /\bAUTOINCREMENT\b/i.test(head)) {
    sqliteScore += 3;
  }
  if (/\bBEGIN\s+TRANSACTION\s*;/i.test(head)) {
    sqliteScore += 2;
  }

  const dbCommentMatch = head.match(/--\s*Database:\s*(`[^`]+`|"[^"]+"|[^\r\n;]+)/i);
  if (dbCommentMatch) {
    databaseName = unquoteIdent(dbCommentMatch[1].trim());
  }

  const setNamesMatch = head.match(/\bSET\s+NAMES\s+['"`]?([A-Za-z0-9_-]+)['"`]?/i);
  if (setNamesMatch) {
    charset = setNamesMatch[1];
    mysqlScore += 1;
  }

  const dialect: SqlDumpDialect =
    pgScore > mysqlScore && pgScore > sqliteScore && pgScore >= 3
      ? 'postgresql'
      : mysqlScore > sqliteScore && mysqlScore >= 2
        ? 'mysql-mariadb'
        : sqliteScore > mysqlScore && sqliteScore >= 2
          ? 'sqlite'
          : 'unknown';

  return {
    dialect,
    serverVersion: serverVersion ?? (dialect === 'sqlite' ? 'SQLite' : dialect === 'postgresql' ? 'PostgreSQL' : undefined),
    dumpToolVersion,
    charset,
    databaseName,
    postgresDetected,
  };
}

function readWordAt(text: string, idx: number): { word: string; end: number } {
  let end = idx;
  while (end < text.length && /[A-Za-z0-9_$]/.test(text[end])) {
    end++;
  }
  return { word: text.slice(idx, end), end };
}

interface SqlStatementSpan {
  text: string;
  start: number;
  end: number;
  delimiterEnd: number;
}

function splitSqlStatements(
  sql: string,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
): { statements: SqlStatementSpan[]; truncated: boolean } {
  const statements: SqlStatementSpan[] = [];
  let delimiter = ';';
  let start = 0;
  let i = 0;
  let atLineStart = true;
  let inTrigger = false;
  let triggerCheckDone = false;
  let beginDepth = 0;
  let truncated = false;

  const pushStatement = (endIdx: number, delimEndIdx: number) => {
    let s = start;
    let e = endIdx;
    while (s < e && /\s/.test(sql[s])) s++;
    while (e > s && /\s/.test(sql[e - 1])) e--;
    if (e > s) {
      if (statements.length >= MAX_STATEMENTS) {
        truncated = true;
        return;
      }
      statements.push({
        text: sql.slice(s, e),
        start: s,
        end: e,
        delimiterEnd: delimEndIdx,
      });
    }
    start = delimEndIdx;
    inTrigger = false;
    triggerCheckDone = false;
    beginDepth = 0;
  };

  while (i < sql.length) {
    // Handle MySQL `DELIMITER <tok>` directive at start of line
    if (atLineStart && beginDepth === 0) {
      let ws = i;
      while (ws < sql.length && (sql[ws] === ' ' || sql[ws] === '\t')) ws++;
      if (sql.slice(ws, ws + 9).toUpperCase() === 'DELIMITER' && (sql[ws + 9] === ' ' || sql[ws + 9] === '\t')) {
        const lineEnd = sql.indexOf('\n', ws);
        const rawLine = (lineEnd === -1 ? sql.slice(ws) : sql.slice(ws, lineEnd)).trim();
        const nextDelim = rawLine.slice(9).trim();
        if (nextDelim.length > 0 && nextDelim.length <= 16) {
          pushStatement(i, i);
          delimiter = nextDelim;
          i = lineEnd === -1 ? sql.length : lineEnd + 1;
          start = i;
          atLineStart = true;
          continue;
        }
      }
    }

    // Handle PostgreSQL `COPY [schema.]table (...) FROM stdin; ... \.` at start of line
    if (atLineStart && beginDepth === 0 && sql.slice(i, i + 5).toUpperCase() === 'COPY ') {
      const copyHeaderEnd = sql.indexOf(';', i);
      if (copyHeaderEnd !== -1 && /\bFROM\s+stdin\s*$/i.test(sql.slice(i, copyHeaderEnd).trim())) {
        let endCopy = copyHeaderEnd + 1;
        while (endCopy < sql.length) {
          const lineStart = endCopy;
          const nextNl = sql.indexOf('\n', lineStart);
          const line = (nextNl === -1 ? sql.slice(lineStart) : sql.slice(lineStart, nextNl)).replace(/\r$/, '');
          endCopy = nextNl === -1 ? sql.length : nextNl + 1;
          if (line === '\\.') {
            break;
          }
        }
        pushStatement(endCopy, endCopy);
        if (truncated) return { statements, truncated };
        i = endCopy;
        start = i;
        atLineStart = true;
        continue;
      }
    }

    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';

    // Check delimiter match outside quotes/comments (and outside trigger BEGIN..END for default ';')
    if (
      (beginDepth === 0 || delimiter !== ';') &&
      sql.startsWith(delimiter, i)
    ) {
      pushStatement(i, i + delimiter.length);
      if (truncated) {
        return { statements, truncated };
      }
      i += delimiter.length;
      start = i;
      atLineStart = false;
      continue;
    }

    if (ch === '\n') {
      atLineStart = true;
      i++;
      continue;
    }

    if (ch !== ' ' && ch !== '\t' && ch !== '\r') {
      atLineStart = false;
    }

    // Line comment --
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }

    // MySQL line comment #
    if (opts.allowHashComments && ch === '#') {
      i++;
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          i += 2;
          break;
        }
        i++;
      }
      continue;
    }

    // PostgreSQL dollar-quoted string ($tag$ ... $tag$)
    if (ch === '$') {
      const tagMatch = sql.slice(i, i + 32).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        const endTag = sql.indexOf(tag, i + tag.length);
        if (endTag !== -1) {
          i = endTag + tag.length;
          continue;
        }
      }
    }

    // Single-quoted string
    if (ch === '\'') {
      i++;
      while (i < sql.length) {
        if (opts.allowBackslashEscapes && sql[i] === '\\' && i + 1 < sql.length) {
          i += 2;
          continue;
        }
        if (sql[i] === '\'') {
          if (sql[i + 1] === '\'') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Double-quoted identifier/string
    if (ch === '"') {
      i++;
      while (i < sql.length) {
        if (opts.allowBackslashEscapes && sql[i] === '\\' && i + 1 < sql.length) {
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Backtick-quoted identifier
    if (ch === '`') {
      i++;
      while (i < sql.length) {
        if (sql[i] === '`') {
          if (sql[i + 1] === '`') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // SQLite bracket-quoted identifier
    if (opts.allowBracketIdents && ch === '[') {
      i++;
      while (i < sql.length && sql[i] !== ']') i++;
      if (i < sql.length) i++;
      continue;
    }

    // Track CREATE TRIGGER ... BEGIN ... END depth when delimiter is ';'
    if (delimiter === ';' && /[A-Za-z]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(sql[i - 1]))) {
      const { word, end } = readWordAt(sql, i);
      const upper = word.toUpperCase();
      if (!triggerCheckDone && upper === 'CREATE') {
        const preview = sql.slice(i, Math.min(sql.length, i + 120));
        const strippedPreview = stripSqlCommentsAndStrings(preview, {
          allowHashComments: opts.allowHashComments,
          allowBackslashEscapes: opts.allowBackslashEscapes,
          preserveDoubleQuoted: false,
          preserveBacktickQuoted: false,
        });
        if (/^CREATE\s+(?:DEFINER\s*=\s*\S+\s+)?(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(strippedPreview)) {
          inTrigger = true;
        }
        triggerCheckDone = true;
      } else if (inTrigger) {
        if (upper === 'BEGIN' || upper === 'CASE') {
          beginDepth++;
        } else if (upper === 'END' && beginDepth > 0) {
          let look = end;
          while (look < sql.length && /\s/.test(sql[look])) look++;
          const nextWord = readWordAt(sql, look).word.toUpperCase();
          if (nextWord !== 'IF' && nextWord !== 'LOOP' && nextWord !== 'WHILE' && nextWord !== 'REPEAT') {
            beginDepth--;
          }
        }
      }
      i = end;
      continue;
    }

    i++;
  }

  pushStatement(sql.length, sql.length);
  return { statements, truncated };
}

function findMatchingParen(
  text: string,
  openIdx: number,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
): number {
  let depth = 0;
  let i = openIdx;

  while (i < text.length) {
    const ch = text[i];
    const next = i + 1 < text.length ? text[i + 1] : '';

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (opts.allowHashComments && ch === '#') {
      i++;
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length) {
        if (text[i] === '*' && text[i + 1] === '/') {
          i += 2;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '\'') {
      i++;
      while (i < text.length) {
        if (opts.allowBackslashEscapes && text[i] === '\\' && i + 1 < text.length) {
          i += 2;
          continue;
        }
        if (text[i] === '\'') {
          if (text[i + 1] === '\'') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < text.length) {
        if (opts.allowBackslashEscapes && text[i] === '\\' && i + 1 < text.length) {
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '`') {
      i++;
      while (i < text.length) {
        if (text[i] === '`') {
          if (text[i + 1] === '`') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (opts.allowBracketIdents && ch === '[') {
      i++;
      while (i < text.length && text[i] !== ']') i++;
      if (i < text.length) i++;
      continue;
    }

    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }

  return -1;
}

function splitTopLevelCommaWithSpans(
  text: string,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
): Array<{ text: string; start: number; end: number }> {
  const parts: Array<{ text: string; start: number; end: number }> = [];
  let depth = 0;
  let start = 0;
  let i = 0;

  const pushSlice = (segStart: number, segEnd: number) => {
    let s = segStart;
    let e = segEnd;
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    parts.push({ text: text.slice(s, e), start: s, end: e });
  };

  while (i < text.length) {
    const ch = text[i];
    const next = i + 1 < text.length ? text[i + 1] : '';

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (opts.allowHashComments && ch === '#') {
      i++;
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length) {
        if (text[i] === '*' && text[i + 1] === '/') {
          i += 2;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '\'') {
      i++;
      while (i < text.length) {
        if (opts.allowBackslashEscapes && text[i] === '\\' && i + 1 < text.length) {
          i += 2;
          continue;
        }
        if (text[i] === '\'') {
          if (text[i + 1] === '\'') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < text.length) {
        if (opts.allowBackslashEscapes && text[i] === '\\' && i + 1 < text.length) {
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '`') {
      i++;
      while (i < text.length) {
        if (text[i] === '`') {
          if (text[i + 1] === '`') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (opts.allowBracketIdents && ch === '[') {
      i++;
      while (i < text.length && text[i] !== ']') i++;
      if (i < text.length) i++;
      continue;
    }

    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    else if (ch === ',' && depth === 0) {
      pushSlice(start, i);
      start = i + 1;
    }
    i++;
  }

  pushSlice(start, text.length);
  return parts;
}

function splitTopLevelComma(
  text: string,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
): string[] {
  return splitTopLevelCommaWithSpans(text, opts).map((p) => p.text);
}

function stripLeadingComments(raw: string, allowHashComments: boolean): string {
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (raw[i] === '-' && raw[i + 1] === '-') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i++;
      continue;
    }
    if (allowHashComments && raw[i] === '#') {
      i++;
      while (i < raw.length && raw[i] !== '\n') i++;
      continue;
    }
    if (raw[i] === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i < raw.length) {
        if (raw[i] === '*' && raw[i + 1] === '/') {
          i += 2;
          break;
        }
        i++;
      }
      continue;
    }
    break;
  }
  return raw.slice(i);
}

function parseIdentList(
  rawList: string,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
): string[] {
  const parts = splitTopLevelComma(rawList, opts);
  const cols: string[] = [];
  for (const part of parts) {
    const clean = stripLeadingComments(part, opts.allowHashComments).trim();
    if (!clean) continue;
    const match = clean.match(/^(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)/);
    if (match) {
      cols.push(unquoteIdent(match[1]));
    }
  }
  return cols;
}

function decodeQuotedString(raw: string, allowBackslashEscapes: boolean): string {
  // Fast slice-based decoder: avoids O(n) char-by-char string allocations on large SQL INSERT dumps
  const chunks: string[] = [];
  let totalLen = 0;
  let segStart = 1; // skip opening quote
  let i = 1;
  const len = raw.length;

  const flush = (end: number) => {
    if (end > segStart && totalLen <= MAX_CELL_CHARS) {
      const slice = raw.slice(segStart, end);
      chunks.push(slice);
      totalLen += slice.length;
    }
  };

  while (i < len) {
    const ch = raw[i];
    if (allowBackslashEscapes && ch === '\\' && i + 1 < len) {
      flush(i);
      const next = raw[i + 1];
      let mapped: string;
      switch (next) {
        case 'n': mapped = '\n'; break;
        case 'r': mapped = '\r'; break;
        case 't': mapped = '\t'; break;
        case 'b': mapped = '\b'; break;
        case '0': mapped = '\0'; break;
        case 'Z': mapped = '\x1a'; break;
        case '\'': mapped = '\''; break;
        case '"': mapped = '"'; break;
        case '\\': mapped = '\\'; break;
        default: mapped = next; break;
      }
      if (totalLen <= MAX_CELL_CHARS) {
        chunks.push(mapped);
        totalLen += mapped.length;
      }
      i += 2;
      segStart = i;
      continue;
    }
    if (ch === '\'') {
      flush(i);
      if (i + 1 < len && raw[i + 1] === '\'') {
        if (totalLen <= MAX_CELL_CHARS) {
          chunks.push('\'');
          totalLen += 1;
        }
        i += 2;
        segStart = i;
        continue;
      }
      segStart = i;
      break;
    }
    i++;
  }

  const out = chunks.length === 1 ? chunks[0] : chunks.join('');
  if (out.length > MAX_CELL_CHARS) {
    return out.slice(0, MAX_CELL_CHARS) + '…';
  }
  return out;
}

function extractDefaultValue(rawRest: string, strippedRest: string, allowBackslashEscapes: boolean): string | null {
  const defMatch = strippedRest.match(/\bDEFAULT\b/i);
  if (!defMatch || defMatch.index === undefined) {
    return null;
  }
  let valueStart = defMatch.index + defMatch[0].length;
  while (valueStart < rawRest.length && /\s/.test(rawRest[valueStart])) {
    valueStart++;
  }
  const tail = rawRest.slice(valueStart);
  if (tail.startsWith('\'')) {
    let i = 1;
    while (i < tail.length) {
      if (allowBackslashEscapes && tail[i] === '\\' && i + 1 < tail.length) {
        i += 2;
        continue;
      }
      if (tail[i] === '\'') {
        if (tail[i + 1] === '\'') {
          i += 2;
          continue;
        }
        return tail.slice(0, i + 1);
      }
      i++;
    }
    return tail.trim();
  }
  if (tail.startsWith('(')) {
    const closeIdx = findMatchingParen(tail, 0, {
      allowHashComments: false,
      allowBackslashEscapes,
      allowBracketIdents: true,
    });
    if (closeIdx !== -1) {
      return tail.slice(0, closeIdx + 1);
    }
  }
  const tokMatch = tail.match(/^([^\s,]+)/);
  return tokMatch ? tokMatch[1] : null;
}

function extractColumnComment(rawRest: string, strippedRest: string, allowBackslashEscapes: boolean): string | undefined {
  const match = strippedRest.match(/\bCOMMENT\b/i);
  if (!match || match.index === undefined) {
    return undefined;
  }
  let valueStart = match.index + match[0].length;
  while (valueStart < rawRest.length && /\s/.test(rawRest[valueStart])) {
    valueStart++;
  }
  const tail = rawRest.slice(valueStart);
  if (tail.startsWith('\'')) {
    return decodeQuotedString(tail, allowBackslashEscapes);
  }
  return undefined;
}

function parseForeignKeyActions(strippedTail: string): { onDelete?: string; onUpdate?: string } {
  const onDeleteMatch = strippedTail.match(/\bON\s+DELETE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)\b/i);
  const onUpdateMatch = strippedTail.match(/\bON\s+UPDATE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)\b/i);
  return {
    onDelete: onDeleteMatch ? onDeleteMatch[1].replace(/\s+/g, ' ').toUpperCase() : undefined,
    onUpdate: onUpdateMatch ? onUpdateMatch[1].replace(/\s+/g, ' ').toUpperCase() : undefined,
  };
}

const COLUMN_CONSTRAINT_STOP = new Set([
  'NOT', 'NULL', 'DEFAULT', 'PRIMARY', 'UNIQUE', 'AUTO_INCREMENT', 'AUTOINCREMENT',
  'REFERENCES', 'CHECK', 'COLLATE', 'COMMENT', 'CHARACTER', 'CHARSET', 'ON',
  'GENERATED', 'AS', 'CONSTRAINT', 'STORED', 'VIRTUAL', 'SRID', 'KEY',
]);

function extractColumnType(rawRest: string, allowBackslashEscapes: boolean): string {
  let i = 0;
  let end = 0;
  let started = false;

  while (i < rawRest.length) {
    while (i < rawRest.length && /\s/.test(rawRest[i])) i++;
    if (i >= rawRest.length) break;
    if (rawRest[i] === '(') {
      const closeIdx = findMatchingParen(rawRest, i, {
        allowHashComments: false,
        allowBackslashEscapes,
        allowBracketIdents: true,
      });
      if (closeIdx === -1) break;
      i = closeIdx + 1;
      end = i;
      started = true;
      continue;
    }
    const { word, end: wordEnd } = readWordAt(rawRest, i);
    if (!word) {
      if (rawRest[i] === '-' && rawRest[i + 1] === '-') break;
      if (rawRest[i] === '/' && rawRest[i + 1] === '*') break;
      i++;
      continue;
    }
    const upper = word.toUpperCase();
    if (started && COLUMN_CONSTRAINT_STOP.has(upper)) {
      break;
    }
    started = true;
    end = wordEnd;
    i = wordEnd;
  }

  return rawRest.slice(0, end).replace(/\s+/g, ' ').trim();
}

function parseCreateTable(
  stmt: string,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
  indexes: SqlDumpIndex[],
): SqlDumpTable | null {
  const openIdx = (() => {
    const stripped = stripSqlCommentsAndStrings(stmt, {
      allowHashComments: opts.allowHashComments,
      allowBackslashEscapes: opts.allowBackslashEscapes,
      preserveDoubleQuoted: false,
      preserveBacktickQuoted: false,
    });
    return stripped.indexOf('(');
  })();
  if (openIdx === -1) return null;

  const headerRaw = stripLeadingComments(stmt.slice(0, openIdx), opts.allowHashComments).trim();
  const headerMatch = headerRaw.match(
    /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)/i,
  );
  if (!headerMatch) return null;

  const tableName = extractObjectName(headerMatch[1]);
  const closeIdx = findMatchingParen(stmt, openIdx, opts);
  if (closeIdx === -1) return null;

  const body = stmt.slice(openIdx + 1, closeIdx);
  const tailRaw = stmt.slice(closeIdx + 1);
  const tailStripped = stripSqlCommentsAndStrings(tailRaw, {
    allowHashComments: opts.allowHashComments,
    allowBackslashEscapes: opts.allowBackslashEscapes,
    preserveDoubleQuoted: false,
    preserveBacktickQuoted: false,
  });

  const engineMatch = tailStripped.match(/\bENGINE\s*=\s*([A-Za-z0-9_]+)/i);
  const charsetMatch = tailStripped.match(/\b(?:DEFAULT\s+)?(?:CHARSET|CHARACTER\s+SET)\s*=?\s*([A-Za-z0-9_-]+)/i);

  const columns: SqlDumpColumn[] = [];
  const primaryKey: string[] = [];
  const foreignKeys: SqlDumpForeignKey[] = [];

  const items = splitTopLevelComma(body, opts);
  for (const rawItem of items) {
    const item = stripLeadingComments(rawItem, opts.allowHashComments).trim();
    if (!item) continue;

    const itemStripped = stripSqlCommentsAndStrings(item, {
      allowHashComments: opts.allowHashComments,
      allowBackslashEscapes: opts.allowBackslashEscapes,
      preserveDoubleQuoted: false,
      preserveBacktickQuoted: false,
    });

    // Optional CONSTRAINT <name> prefix
    let constraintName: string | undefined;
    let effectiveItem = item;
    let effectiveStripped = itemStripped;
    const cMatch = item.match(/^CONSTRAINT\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)\s+/i);
    if (cMatch) {
      constraintName = unquoteIdent(cMatch[1]);
      effectiveItem = item.slice(cMatch[0].length);
      effectiveStripped = itemStripped.slice(cMatch[0].length);
    }

    // Table-level PRIMARY KEY (...)
    if (/^PRIMARY\s+KEY\b/i.test(effectiveStripped)) {
      const pOpen = effectiveStripped.indexOf('(');
      const pClose = pOpen !== -1 ? findMatchingParen(effectiveItem, pOpen, opts) : -1;
      if (pOpen !== -1 && pClose !== -1) {
        const pkCols = parseIdentList(effectiveItem.slice(pOpen + 1, pClose), opts);
        for (const pkCol of pkCols) {
          if (!primaryKey.includes(pkCol)) primaryKey.push(pkCol);
        }
      }
      continue;
    }

    // Table-level FOREIGN KEY (...) REFERENCES tbl (...)
    if (/^FOREIGN\s+KEY\b/i.test(effectiveStripped)) {
      const fk = parseForeignKeyClause(effectiveItem, opts, constraintName);
      if (fk) foreignKeys.push(fk);
      continue;
    }

    // Table-level UNIQUE [KEY|INDEX] [name] (...)
    if (/^UNIQUE(?:\s+(?:KEY|INDEX))?\b/i.test(effectiveStripped)) {
      const pOpen = effectiveStripped.indexOf('(');
      const pClose = pOpen !== -1 ? findMatchingParen(effectiveItem, pOpen, opts) : -1;
      if (pOpen !== -1 && pClose !== -1) {
        const idxHeader = effectiveItem.slice(0, pOpen).trim();
        const nameMatch = idxHeader.match(/^UNIQUE(?:\s+(?:KEY|INDEX))?\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)$/i);
        const idxCols = parseIdentList(effectiveItem.slice(pOpen + 1, pClose), opts);
        const idxName = constraintName ?? (nameMatch ? unquoteIdent(nameMatch[1]) : `uq_${tableName}_${idxCols.join('_')}`);
        if (indexes.length < MAX_INDEXES) {
          indexes.push({
            name: idxName,
            tableName,
            columns: idxCols,
            unique: true,
            source: 'create-table',
          });
        }
        if (idxCols.length === 1) {
          const targetCol = columns.find((c) => c.name.toLowerCase() === idxCols[0].toLowerCase());
          if (targetCol) targetCol.unique = true;
        }
      }
      continue;
    }

    // Table-level KEY / INDEX / FULLTEXT / SPATIAL
    if (/^(?:FULLTEXT|SPATIAL)?\s*(?:KEY|INDEX)\b/i.test(effectiveStripped)) {
      const pOpen = effectiveStripped.indexOf('(');
      const pClose = pOpen !== -1 ? findMatchingParen(effectiveItem, pOpen, opts) : -1;
      if (pOpen !== -1 && pClose !== -1) {
        const idxHeader = effectiveItem.slice(0, pOpen).trim();
        const nameMatch = idxHeader.match(/^(?:(?:FULLTEXT|SPATIAL)\s+)?(?:KEY|INDEX)\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)$/i);
        const idxCols = parseIdentList(effectiveItem.slice(pOpen + 1, pClose), opts);
        const idxName = nameMatch ? unquoteIdent(nameMatch[1]) : `idx_${tableName}_${idxCols.join('_')}`;
        if (indexes.length < MAX_INDEXES) {
          indexes.push({
            name: idxName,
            tableName,
            columns: idxCols,
            unique: false,
            source: 'create-table',
          });
        }
      }
      continue;
    }

    // Table-level CHECK (...)
    if (/^CHECK\s*\(/i.test(effectiveStripped)) {
      continue;
    }

    // Column definition
    const colMatch = item.match(/^(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)\s*([\s\S]*)$/);
    if (!colMatch) continue;

    const colName = unquoteIdent(colMatch[1]);
    const restRaw = colMatch[2].trim();
    const restStripped = stripSqlCommentsAndStrings(restRaw, {
      allowHashComments: opts.allowHashComments,
      allowBackslashEscapes: opts.allowBackslashEscapes,
      preserveDoubleQuoted: false,
      preserveBacktickQuoted: false,
    });

    const colType = extractColumnType(restRaw, opts.allowBackslashEscapes);
    const notNull = /\bNOT\s+NULL\b/i.test(restStripped);
    const autoIncrement =
      /\bAUTO_?INCREMENT\b/i.test(restStripped) ||
      /\b(?:BIG|SMALL)?SERIAL\b/i.test(colType) ||
      /\bGENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY\b/i.test(restStripped);
    const unique = /\bUNIQUE\b/i.test(restStripped);
    const isInlinePk = /\bPRIMARY\s+KEY\b/i.test(restStripped);
    const defaultValue = extractDefaultValue(restRaw, restStripped, opts.allowBackslashEscapes);
    const comment = extractColumnComment(restRaw, restStripped, opts.allowBackslashEscapes);

    if (isInlinePk && !primaryKey.includes(colName)) {
      primaryKey.push(colName);
    }

    // Inline REFERENCES tbl (col)
    const refMatch = restStripped.match(/\bREFERENCES\b/i);
    if (refMatch && refMatch.index !== undefined) {
      const refTail = restRaw.slice(refMatch.index);
      const refParsed = refTail.match(
        /^REFERENCES\s+((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)/i,
      );
      if (refParsed) {
        const refTable = extractObjectName(refParsed[1]);
        const afterRefTable = refTail.slice(refParsed[0].length);
        let refColumns: string[] = [];
        const pTrim = afterRefTable.trimStart();
        if (pTrim.startsWith('(')) {
          const closeP = findMatchingParen(pTrim, 0, opts);
          if (closeP !== -1) {
            refColumns = parseIdentList(pTrim.slice(1, closeP), opts);
          }
        }
        const actions = parseForeignKeyActions(restStripped.slice(refMatch.index));
        foreignKeys.push({
          columns: [colName],
          refTable,
          refColumns,
          onDelete: actions.onDelete,
          onUpdate: actions.onUpdate,
        });
      }
    }

    columns.push({
      name: colName,
      type: colType,
      notNull,
      defaultValue,
      autoIncrement,
      unique,
      primaryKey: isInlinePk,
      comment,
    });
  }

  // Sync primaryKey flags from table-level PRIMARY KEY clauses
  const pkSet = new Set(primaryKey.map((k) => k.toLowerCase()));
  for (const col of columns) {
    if (pkSet.has(col.name.toLowerCase())) {
      col.primaryKey = true;
    }
  }

  return {
    name: tableName,
    columns,
    primaryKey,
    foreignKeys,
    withoutRowid: isWithoutRowidTable(stmt),
    engine: engineMatch?.[1],
    charset: charsetMatch?.[1],
    rawDdl: truncateDdl(stmt),
    sampleRows: [],
    sampleColumns: columns.map((c) => c.name),
    totalInsertedRowsSeen: 0,
    sampleTruncated: false,
  };
}

function parseForeignKeyClause(
  clause: string,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
  constraintName?: string,
): SqlDumpForeignKey | null {
  const fkOpen = clause.indexOf('(');
  if (fkOpen === -1) return null;
  const fkClose = findMatchingParen(clause, fkOpen, opts);
  if (fkClose === -1) return null;
  const fkCols = parseIdentList(clause.slice(fkOpen + 1, fkClose), opts);

  const afterFk = clause.slice(fkClose + 1);
  const refMatch = afterFk.match(
    /^\s*REFERENCES\s+((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)/i,
  );
  if (!refMatch) return null;

  const refTable = extractObjectName(refMatch[1]);
  const afterRef = afterFk.slice(refMatch[0].length);
  let refCols: string[] = [];
  const trimmedAfterRef = afterRef.trimStart();
  if (trimmedAfterRef.startsWith('(')) {
    const rClose = findMatchingParen(trimmedAfterRef, 0, opts);
    if (rClose !== -1) {
      refCols = parseIdentList(trimmedAfterRef.slice(1, rClose), opts);
    }
  }

  const actionsStripped = stripSqlCommentsAndStrings(afterRef, {
    allowHashComments: opts.allowHashComments,
    allowBackslashEscapes: opts.allowBackslashEscapes,
    preserveDoubleQuoted: false,
    preserveBacktickQuoted: false,
  });
  const actions = parseForeignKeyActions(actionsStripped);

  return {
    name: constraintName,
    columns: fkCols,
    refTable,
    refColumns: refCols,
    onDelete: actions.onDelete,
    onUpdate: actions.onUpdate,
  };
}

function parseAlterTable(
  stmt: string,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
  tableMap: Map<string, SqlDumpTable>,
  indexes: SqlDumpIndex[],
): void {
  const headerMatch = stmt.match(
    /^ALTER\s+TABLE\s+(?:ONLY\s+)?((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)\s+([\s\S]+)$/i,
  );
  if (!headerMatch) return;

  const tableName = extractObjectName(headerMatch[1]);
  const table = tableMap.get(tableName.toLowerCase());
  const actions = splitTopLevelComma(headerMatch[2], opts);

  for (const rawAction of actions) {
    const action = stripLeadingComments(rawAction, opts.allowHashComments).trim();
    if (!action) continue;
    const actionStripped = stripSqlCommentsAndStrings(action, {
      allowHashComments: opts.allowHashComments,
      allowBackslashEscapes: opts.allowBackslashEscapes,
      preserveDoubleQuoted: false,
      preserveBacktickQuoted: false,
    });

    // ADD [CONSTRAINT name] PRIMARY KEY (...)
    if (/^ADD\s+(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\b/i.test(actionStripped) || /^ADD\s+CONSTRAINT\b[\s\S]*\bPRIMARY\s+KEY\b/i.test(actionStripped)) {
      const pOpen = actionStripped.indexOf('(');
      const pClose = pOpen !== -1 ? findMatchingParen(action, pOpen, opts) : -1;
      if (pOpen !== -1 && pClose !== -1 && table) {
        const pkCols = parseIdentList(action.slice(pOpen + 1, pClose), opts);
        for (const colName of pkCols) {
          if (!table.primaryKey.includes(colName)) {
            table.primaryKey.push(colName);
          }
          const col = table.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
          if (col) col.primaryKey = true;
        }
      }
      continue;
    }

    // ADD [CONSTRAINT name] FOREIGN KEY (...) REFERENCES ...
    if (/^ADD\s+(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\b/i.test(actionStripped) || /^ADD\s+CONSTRAINT\b[\s\S]*\bFOREIGN\s+KEY\b/i.test(actionStripped)) {
      const cMatch = action.match(/^ADD\s+CONSTRAINT\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)\s+/i);
      const constraintName = cMatch ? unquoteIdent(cMatch[1]) : undefined;
      const fkStart = actionStripped.search(/\bFOREIGN\s+KEY\b/i);
      if (fkStart !== -1 && table) {
        const fk = parseForeignKeyClause(action.slice(fkStart), opts, constraintName);
        if (fk) table.foreignKeys.push(fk);
      }
      continue;
    }

    // ADD [CONSTRAINT name] UNIQUE [KEY|INDEX] [name] (...)
    if (/^ADD\s+(?:CONSTRAINT\s+\S+\s+)?UNIQUE\b/i.test(actionStripped)) {
      const pOpen = actionStripped.indexOf('(');
      const pClose = pOpen !== -1 ? findMatchingParen(action, pOpen, opts) : -1;
      if (pOpen !== -1 && pClose !== -1) {
        const beforeParen = action.slice(0, pOpen).trim();
        const nameMatch = beforeParen.match(/^ADD\s+UNIQUE(?:\s+(?:KEY|INDEX))?\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)$/i);
        const idxCols = parseIdentList(action.slice(pOpen + 1, pClose), opts);
        const idxName = nameMatch ? unquoteIdent(nameMatch[1]) : `uq_${tableName}_${idxCols.join('_')}`;
        if (indexes.length < MAX_INDEXES) {
          indexes.push({
            name: idxName,
            tableName: table?.name ?? tableName,
            columns: idxCols,
            unique: true,
            source: 'alter-table',
            rawDdl: truncateDdl(action),
          });
        }
        if (table && idxCols.length === 1) {
          const col = table.columns.find((c) => c.name.toLowerCase() === idxCols[0].toLowerCase());
          if (col) col.unique = true;
        }
      }
      continue;
    }

    // ADD [FULLTEXT|SPATIAL] KEY|INDEX [name] (...)
    if (/^ADD\s+(?:(?:FULLTEXT|SPATIAL)\s+)?(?:KEY|INDEX)\b/i.test(actionStripped)) {
      const pOpen = actionStripped.indexOf('(');
      const pClose = pOpen !== -1 ? findMatchingParen(action, pOpen, opts) : -1;
      if (pOpen !== -1 && pClose !== -1) {
        const beforeParen = action.slice(0, pOpen).trim();
        const nameMatch = beforeParen.match(/^ADD\s+(?:(?:FULLTEXT|SPATIAL)\s+)?(?:KEY|INDEX)\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)$/i);
        const idxCols = parseIdentList(action.slice(pOpen + 1, pClose), opts);
        const idxName = nameMatch ? unquoteIdent(nameMatch[1]) : `idx_${tableName}_${idxCols.join('_')}`;
        if (indexes.length < MAX_INDEXES) {
          indexes.push({
            name: idxName,
            tableName: table?.name ?? tableName,
            columns: idxCols,
            unique: false,
            source: 'alter-table',
            rawDdl: truncateDdl(action),
          });
        }
      }
      continue;
    }

    // MODIFY [COLUMN] col ... AUTO_INCREMENT (common phpMyAdmin pattern)
    if (table && /^MODIFY(?:\s+COLUMN)?\b/i.test(actionStripped) && /\bAUTO_?INCREMENT\b/i.test(actionStripped)) {
      const mCol = action.match(/^MODIFY(?:\s+COLUMN)?\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)/i);
      if (mCol) {
        const colName = unquoteIdent(mCol[1]);
        const col = table.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
        if (col) col.autoIncrement = true;
      }
      continue;
    }

    // ADD [COLUMN] col_name col_type ...
    if (table && /^ADD\s+(?:COLUMN\s+)?/i.test(actionStripped)) {
      const addMatch = action.match(/^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s(]+)\s*([\s\S]*)$/i);
      if (addMatch) {
        const colName = unquoteIdent(addMatch[1]);
        const kw = colName.toUpperCase();
        if (kw !== 'CONSTRAINT' && kw !== 'PRIMARY' && kw !== 'FOREIGN' && kw !== 'UNIQUE' && kw !== 'INDEX' && kw !== 'KEY' && kw !== 'CHECK') {
          const restRaw = addMatch[2].trim();
          const restStripped = stripSqlCommentsAndStrings(restRaw, {
            allowHashComments: opts.allowHashComments,
            allowBackslashEscapes: opts.allowBackslashEscapes,
            preserveDoubleQuoted: false,
            preserveBacktickQuoted: false,
          });
          if (!table.columns.some((c) => c.name.toLowerCase() === colName.toLowerCase())) {
            const colType = extractColumnType(restRaw, opts.allowBackslashEscapes);
            const isPk = /\bPRIMARY\s+KEY\b/i.test(restStripped);
            table.columns.push({
              name: colName,
              type: colType,
              notNull: /\bNOT\s+NULL\b/i.test(restStripped),
              defaultValue: extractDefaultValue(restRaw, restStripped, opts.allowBackslashEscapes),
              autoIncrement: /\bAUTO_?INCREMENT\b/i.test(restStripped),
              unique: /\bUNIQUE\b/i.test(restStripped),
              primaryKey: isPk,
              comment: extractColumnComment(restRaw, restStripped, opts.allowBackslashEscapes),
            });
            if (isPk && !table.primaryKey.includes(colName)) {
              table.primaryKey.push(colName);
            }
            if (table.sampleRows.length === 0) {
              table.sampleColumns = table.columns.map((c) => c.name);
            }
          }
        }
      }
    }
  }
}

function parseInsertValueToken(raw: string, allowBackslashEscapes: boolean): unknown {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.startsWith('\'') && trimmed.length >= 2) {
    return decodeQuotedString(trimmed, allowBackslashEscapes);
  }
  const upper = trimmed.toUpperCase();
  if (upper === 'NULL') return null;
  if (upper === 'TRUE') return true;
  if (upper === 'FALSE') return false;
  if (/^[+-]?\d+$/.test(trimmed)) {
    const asNum = Number(trimmed);
    return Number.isSafeInteger(asNum) ? asNum : trimmed;
  }
  if (/^[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const asNum = Number(trimmed);
    return Number.isFinite(asNum) ? asNum : trimmed;
  }
  return trimmed.length > MAX_CELL_CHARS ? trimmed.slice(0, MAX_CELL_CHARS) + '…' : trimmed;
}

function parseInsertInto(
  stmt: string,
  stmtOffsetInSql: number,
  stmtRawStart: number,
  stmtDelimiterEnd: number,
  opts: { allowHashComments: boolean; allowBackslashEscapes: boolean; allowBracketIdents: boolean },
  tableMap: Map<string, SqlDumpTable>,
  warnings: string[],
  warnedMissingTables: Set<string>,
): void {
  const headMatch = stmt.match(
    /^INSERT\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY)\s+)?(?:IGNORE\s+)?(?:OR\s+(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)\s+)?(?:INTO\s+)?((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)\s*/i,
  );
  if (!headMatch) return;

  const tableName = extractObjectName(headMatch[1]);
  const tableKey = tableName.toLowerCase();
  const table = tableMap.get(tableKey);
  if (!table) {
    if (!warnedMissingTables.has(tableKey) && warnedMissingTables.size < 20) {
      warnedMissingTables.add(tableKey);
      warnings.push(`Bỏ qua INSERT cho bảng "${tableName}" vì không tìm thấy CREATE TABLE tương ứng.`);
    }
    return;
  }

  let cursor = headMatch[0].length;
  let explicitCols: string[] | null = null;
  if (stmt[cursor] === '(') {
    const closeColIdx = findMatchingParen(stmt, cursor, opts);
    if (closeColIdx === -1) return;
    explicitCols = parseIdentList(stmt.slice(cursor + 1, closeColIdx), opts);
    cursor = closeColIdx + 1;
  }

  const afterCols = stmt.slice(cursor);
  const valuesMatch = afterCols.match(/^\s*VALUES?\s*/i);
  if (!valuesMatch) return;

  if (explicitCols && explicitCols.length > 0 && table.sampleRows.length === 0) {
    table.sampleColumns = explicitCols;
  }

  table.lastInsertEnd = stmtDelimiterEnd;

  const stmtRows: SqlDumpRowSpan[] = [];
  let totalTuplesInStmt = 0;
  let prevCommaAbs: number | undefined;

  let pos = cursor + valuesMatch[0].length;
  while (pos < stmt.length) {
    // Skip whitespace & comments between tuples
    const skipped = stripLeadingComments(stmt.slice(pos), opts.allowHashComments);
    pos = stmt.length - skipped.length;
    if (pos >= stmt.length || stmt[pos] !== '(') {
      break;
    }

    const closeTupleIdx = findMatchingParen(stmt, pos, opts);
    if (closeTupleIdx === -1) {
      warnings.push(`Phát hiện tuple INSERT không đóng ngoặc trong bảng "${table.name}".`);
      break;
    }

    totalTuplesInStmt++;
    if (table.totalInsertedRowsSeen < MAX_INSERT_ROWS_COUNTED) {
      table.totalInsertedRowsSeen++;
    }

    const afterClosePos = closeTupleIdx + 1;
    const afterTuple = stripLeadingComments(stmt.slice(afterClosePos), opts.allowHashComments);
    const commaPosLocal = stmt.length - afterTuple.length;
    const hasNextComma = stmt[commaPosLocal] === ',';
    const nextCommaAbs = hasNextComma ? stmtOffsetInSql + commaPosLocal : undefined;

    if (table.sampleRows.length < MAX_SAMPLE_ROWS_PER_TABLE) {
      const tupleBody = stmt.slice(pos + 1, closeTupleIdx);
      const tupleBodyAbsStart = stmtOffsetInSql + pos + 1;
      const rawTokenSpans = splitTopLevelCommaWithSpans(tupleBody, opts);
      const row = rawTokenSpans.map((tok) => parseInsertValueToken(tok.text, opts.allowBackslashEscapes));
      table.sampleRows.push(row);
      const rowSpan: SqlDumpRowSpan = {
        tupleStart: stmtOffsetInSql + pos,
        tupleEnd: stmtOffsetInSql + closeTupleIdx + 1,
        stmtStart: stmtRawStart,
        stmtDelimiterEnd,
        rowCountInStmt: 0,
        prevCommaPos: prevCommaAbs,
        nextCommaPos: nextCommaAbs,
        cellSpans: rawTokenSpans.map((tok) => ({
          start: tupleBodyAbsStart + tok.start,
          end: tupleBodyAbsStart + tok.end,
        })),
      };
      if (!table.sampleRowSpans) table.sampleRowSpans = [];
      table.sampleRowSpans.push(rowSpan);
      stmtRows.push(rowSpan);
    } else {
      table.sampleTruncated = true;
    }

    if (hasNextComma) {
      prevCommaAbs = nextCommaAbs;
      pos = commaPosLocal + 1;
      continue;
    }
    break;
  }

  for (const rs of stmtRows) {
    rs.rowCountInStmt = totalTuplesInStmt;
  }
}

function buildSqlDumpMarkdown(
  payload: Omit<SqlDumpPayload, 'markdownExport'>,
  sha256Short?: string,
): SafeMarkdownExport {
  const lines: string[] = [
    `# SQL Dump Summary: ${escapeUntrustedMarkdownText(payload.fileName)}`,
    '',
    `- **Dialect**: ${payload.dialect}${payload.serverVersion ? ` (${escapeUntrustedMarkdownText(payload.serverVersion)})` : ''}`,
    ...(payload.dumpToolVersion ? [`- **Tool**: ${escapeUntrustedMarkdownText(payload.dumpToolVersion)}`] : []),
    ...(payload.databaseName ? [`- **Database**: \`${escapeUntrustedMarkdownText(payload.databaseName)}\``] : []),
    ...(payload.charset ? [`- **Charset**: \`${escapeUntrustedMarkdownText(payload.charset)}\``] : []),
    `- **Objects**: ${payload.tables.length} tables, ${payload.views.length} views, ${payload.indexes.length} indexes, ${payload.triggers.length} triggers`,
    `- **Note**: ${escapeUntrustedMarkdownText(payload.dialectNote)}`,
    '',
  ];

  if (payload.tables.length > 0) {
    lines.push('## Tables');
    lines.push('');
    lines.push('| Table | Columns | Primary Key | Foreign Keys | Rows (seen) |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const t of payload.tables) {
      lines.push(
        `| ${escapeMarkdownTableCell(t.name)} | ${t.columns.length} | ${escapeMarkdownTableCell(t.primaryKey.join(', ') || '—')} | ${t.foreignKeys.length} | ${t.totalInsertedRowsSeen}${t.sampleTruncated ? '+' : ''} |`,
      );
    }
  }

  if (payload.views.length > 0) {
    lines.push('');
    lines.push(`## Views (${payload.views.length})`);
    lines.push('');
    for (const v of payload.views) {
      lines.push(`- \`${escapeUntrustedMarkdownText(v.name)}\``);
    }
  }

  if (payload.triggers.length > 0) {
    lines.push('');
    lines.push(`## Triggers (${payload.triggers.length})`);
    lines.push('');
    for (const tr of payload.triggers) {
      lines.push(`- \`${escapeUntrustedMarkdownText(tr.name)}\` ON \`${escapeUntrustedMarkdownText(tr.tableName)}\``);
    }
  }

  return buildSafeMarkdownExport({
    fileName: payload.fileName,
    format: `SQL Dump (${payload.dialect})`,
    sha256Short,
    bodyMarkdown: lines.join('\n'),
  });
}

/**
 * Offline `.sql` dump parser supporting MySQL/MariaDB (phpMyAdmin / XAMPP style)
 * and SQLite dialects. PostgreSQL dumps are handled on a best-effort basis only.
 */
export function parseSqlDump(
  input: string | Uint8Array,
  fileName: string,
  sha256Short?: string,
): SqlDumpPayload {
  let rawSql: string;
  let encoding = 'utf-8';
  const warnings: string[] = [];
  let scanTruncated = false;

  if (typeof input === 'string') {
    rawSql = input;
  } else {
    const decoded = detectAndDecodeBuffer(input);
    rawSql = decoded.text;
    encoding = decoded.encoding;
  }

  const totalBytesScanned = Math.min(rawSql.length, MAX_SCAN_CHARS);
  if (rawSql.length > MAX_SCAN_CHARS) {
    rawSql = rawSql.slice(0, MAX_SCAN_CHARS);
    scanTruncated = true;
    warnings.push(`File SQL lớn hơn giới hạn quét ${Math.round(MAX_SCAN_CHARS / (1024 * 1024))} MB; chỉ phân tích phần đầu.`);
  }

  const header = detectHeaderInfo(rawSql);

  const dialectOpts = {
    allowHashComments: header.dialect === 'mysql-mariadb' || header.dialect === 'unknown',
    allowBackslashEscapes: header.dialect !== 'sqlite',
    allowBracketIdents: header.dialect === 'sqlite',
  };

  const { statements, truncated: stmtTruncated } = splitSqlStatements(rawSql, dialectOpts);
  if (stmtTruncated) {
    scanTruncated = true;
    warnings.push(`Số lượng câu lệnh SQL vượt quá ${MAX_STATEMENTS}; đã dừng quét để đảm bảo an toàn.`);
  }

  const tables: SqlDumpTable[] = [];
  const tableMap = new Map<string, SqlDumpTable>();
  const views: SqlDumpView[] = [];
  const triggers: SqlDumpTrigger[] = [];
  const indexes: SqlDumpIndex[] = [];
  const warnedMissingTables = new Set<string>();
  let databaseName = header.databaseName;
  let charset = header.charset;

  for (const stmtSpan of statements) {
    const rawStmt = stmtSpan.text;
    const strippedLead = stripLeadingComments(rawStmt, dialectOpts.allowHashComments);
    const leadOffset = rawStmt.length - strippedLead.length;
    const stmt = strippedLead.trim();
    if (!stmt) continue;
    const stmtAbsStart = stmtSpan.start + leadOffset;

    // Handle MySQL conditional comment directive: /*!40101 SET NAMES utf8mb4 */
    const condMatch = stmt.match(/^\/\*!\d+\s+([\s\S]+?)\s*\*\/$/);
    const effective = condMatch ? condMatch[1].trim() : stmt;
    if (!effective) continue;
    const effectiveAbsStart = condMatch ? stmtAbsStart + stmt.indexOf(effective) : stmtAbsStart;
    const effectiveAbsEnd = effectiveAbsStart + effective.length;

    const upperHead = effective.slice(0, 64).toUpperCase();

    if (upperHead.startsWith('USE ')) {
      const useMatch = effective.match(/^USE\s+(`(?:``|[^`])*`|"(?:""|[^"])*"|[^\s;]+)/i);
      if (useMatch) {
        databaseName = unquoteIdent(useMatch[1]);
      }
      continue;
    }

    if (upperHead.startsWith('SET ')) {
      const namesMatch = effective.match(/^SET\s+NAMES\s+['"`]?([A-Za-z0-9_-]+)['"`]?/i);
      if (namesMatch && !charset) {
        charset = namesMatch[1];
      }
      continue;
    }

    if (/^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\b/i.test(effective)) {
      if (tables.length >= MAX_TABLES) {
        scanTruncated = true;
        warnings.push(`Số lượng bảng vượt quá ${MAX_TABLES}; bỏ qua các bảng tiếp theo.`);
        continue;
      }
      const table = parseCreateTable(effective, dialectOpts, indexes);
      if (table) {
        table.ddlSpan = { start: effectiveAbsStart, end: effectiveAbsEnd };
        tables.push(table);
        tableMap.set(table.name.toLowerCase(), table);
        if (!charset && table.charset) {
          charset = table.charset;
        }
      } else {
        warnings.push(`Không thể phân tích cú pháp một câu lệnh CREATE TABLE.`);
      }
      continue;
    }

    if (/^ALTER\s+TABLE\b/i.test(effective)) {
      parseAlterTable(effective, dialectOpts, tableMap, indexes);
      continue;
    }

    if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:ALGORITHM\s*=\s*\S+\s+)?(?:DEFINER\s*=\s*\S+\s+)?(?:SQL\s+SECURITY\s+\S+\s+)?(?:TEMP(?:ORARY)?\s+)?VIEW\b/i.test(effective)) {
      if (views.length < MAX_VIEWS) {
        const viewMatch = effective.match(/\bVIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)/i);
        if (viewMatch) {
          views.push({
            name: extractObjectName(viewMatch[1]),
            rawDdl: truncateDdl(effective),
          });
        }
      }
      continue;
    }

    if (/^CREATE\s+(?:UNIQUE\s+)?(?:FULLTEXT\s+|SPATIAL\s+)?INDEX\b/i.test(effective)) {
      if (indexes.length < MAX_INDEXES) {
        const idxStripped = stripSqlCommentsAndStrings(effective, {
          allowHashComments: dialectOpts.allowHashComments,
          allowBackslashEscapes: dialectOpts.allowBackslashEscapes,
          preserveDoubleQuoted: false,
          preserveBacktickQuoted: false,
        });
        const unique = /^CREATE\s+UNIQUE\b/i.test(idxStripped);
        const idxMatch = effective.match(
          /^CREATE\s+(?:UNIQUE\s+)?(?:FULLTEXT\s+|SPATIAL\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)\s+ON\s+(?:ONLY\s+)?((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)/i,
        );
        if (idxMatch) {
          const pOpen = idxStripped.indexOf('(', idxMatch[0].length);
          const pClose = pOpen !== -1 ? findMatchingParen(effective, pOpen, dialectOpts) : -1;
          const idxCols = pOpen !== -1 && pClose !== -1
            ? parseIdentList(effective.slice(pOpen + 1, pClose), dialectOpts)
            : [];
          indexes.push({
            name: extractObjectName(idxMatch[1]),
            tableName: extractObjectName(idxMatch[2]),
            columns: idxCols,
            unique,
            source: 'create-index',
            rawDdl: truncateDdl(effective),
          });
        }
      }
      continue;
    }

    if (/^CREATE\s+(?:DEFINER\s*=\s*\S+\s+)?(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(effective)) {
      if (triggers.length < MAX_TRIGGERS) {
        const trStripped = stripSqlCommentsAndStrings(effective, {
          allowHashComments: dialectOpts.allowHashComments,
          allowBackslashEscapes: dialectOpts.allowBackslashEscapes,
          preserveDoubleQuoted: false,
          preserveBacktickQuoted: false,
        });
        const nameMatch = effective.match(
          /^CREATE\s+(?:DEFINER\s*=\s*\S+\s+)?(?:TEMP(?:ORARY)?\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)/i,
        );
        const timingMatch = trStripped.match(/\b(BEFORE|AFTER|INSTEAD\s+OF)\s+(INSERT|UPDATE|DELETE)\b/i);
        const afterTiming = timingMatch && timingMatch.index !== undefined
          ? effective.slice(timingMatch.index + timingMatch[0].length)
          : effective;
        const onMatch = afterTiming.match(/\bON\s+((?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\[[^\]]*\]|[^\s.(]+))?)/i);
        if (nameMatch) {
          triggers.push({
            name: extractObjectName(nameMatch[1]),
            tableName: onMatch ? extractObjectName(onMatch[1]) : '',
            timing: timingMatch ? timingMatch[1].replace(/\s+/g, ' ').toUpperCase() : undefined,
            event: timingMatch ? timingMatch[2].toUpperCase() : undefined,
            rawDdl: truncateDdl(effective),
          });
        }
      }
      continue;
    }

    if (/^COPY\s+/i.test(effective)) {
      const copyHeaderEnd = effective.indexOf(';');
      if (copyHeaderEnd !== -1) {
        const copyHead = effective.slice(0, copyHeaderEnd).trim();
        const copyMatch = copyHead.match(
          /^COPY\s+((?:`(?:``|[^`])*`|"(?:""|[^"])*"|[^\s.(]+)(?:\s*\.\s*(?:`(?:``|[^`])*`|"(?:""|[^"])*"|[^\s.(]+))?)(?:\s*\(([^)]+)\))?\s+FROM\s+stdin$/i,
        );
        if (copyMatch) {
          const tableName = extractObjectName(copyMatch[1]);
          const table = tableMap.get(tableName.toLowerCase());
          if (table) {
            if (copyMatch[2] && table.sampleRows.length === 0) {
              table.sampleColumns = parseIdentList(copyMatch[2], dialectOpts);
            }
            const body = effective.slice(copyHeaderEnd + 1);
            const lines = body.split(/\r?\n/);
            for (const line of lines) {
              if (!line) continue;
              if (line === '\\.') break;
              if (table.totalInsertedRowsSeen < MAX_INSERT_ROWS_COUNTED) {
                table.totalInsertedRowsSeen++;
              }
              if (table.sampleRows.length < MAX_SAMPLE_ROWS_PER_TABLE) {
                const rawFields = line.split('\t');
                const row = rawFields.map((f) => {
                  if (f === '\\N') return null;
                  const decoded = f.replace(/\\([nrt\\])/g, (_m, ch: string) =>
                    ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : '\\',
                  );
                  return decoded.length > MAX_CELL_CHARS ? decoded.slice(0, MAX_CELL_CHARS) + '…' : decoded;
                });
                table.sampleRows.push(row);
              } else {
                table.sampleTruncated = true;
              }
            }
          }
        }
      }
      continue;
    }

    if (/^INSERT\s+/i.test(effective)) {
      parseInsertInto(
        effective,
        effectiveAbsStart,
        stmtAbsStart,
        stmtSpan.delimiterEnd,
        dialectOpts,
        tableMap,
        warnings,
        warnedMissingTables,
      );
    }
  }

  const dialectNote =
    header.dialect === 'mysql-mariadb'
      ? 'Hỗ trợ cú pháp dump MySQL / MariaDB (phpMyAdmin / XAMPP).'
      : header.dialect === 'sqlite'
        ? 'Hỗ trợ cú pháp dump SQLite.'
        : header.dialect === 'postgresql'
          ? 'Hỗ trợ cú pháp dump PostgreSQL (pg_dump: CREATE TABLE, SERIAL, ALTER TABLE ONLY, COPY FROM stdin, $$ triggers).'
          : 'Không nhận diện chắc chắn phương ngữ (đã quét theo chế độ tổng quát). Hỗ trợ: MySQL/MariaDB, SQLite và PostgreSQL.';

  const rawSourceEditable = !scanTruncated && rawSql.length <= MAX_EDITABLE_SQL_CHARS;
  const basePayload: Omit<SqlDumpPayload, 'markdownExport'> = {
    kind: 'sqlDump',
    fileName,
    dialect: header.dialect,
    dialectNote,
    serverVersion: header.serverVersion,
    dumpToolVersion: header.dumpToolVersion,
    charset,
    databaseName,
    encoding,
    tables,
    views,
    triggers,
    indexes,
    warnings,
    scanTruncated,
    totalBytesScanned,
    statementCount: statements.length,
    rawSourcePreview: rawSql.length > MAX_EDITABLE_SQL_CHARS ? rawSql.slice(0, 65_536) + '\n-- ... [preview truncated]' : rawSql,
    rawSourceEditable,
  };

  return {
    ...basePayload,
    markdownExport: buildSqlDumpMarkdown(basePayload, sha256Short),
  };
}
