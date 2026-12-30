// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import type { SqlDumpMutation, SqlDumpPayload, SqliteColumnDefDto } from './protocol';

export function quoteSqlIdent(ident: string, dialect: SqlDumpPayload['dialect']): string {
  const clean = ident.trim();
  if (dialect === 'mysql-mariadb') {
    return '`' + clean.replaceAll('`', '``') + '`';
  }
  return '"' + clean.replaceAll('"', '""') + '"';
}

function isNumericSqlType(colType: string | undefined): boolean {
  if (!colType) return false;
  return /^(?:TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|SERIAL|BIGSERIAL|SMALLSERIAL)\b/i.test(
    colType.trim(),
  );
}

function isBooleanSqlType(colType: string | undefined): boolean {
  if (!colType) return false;
  return /^BOOL(?:EAN)?\b/i.test(colType.trim());
}

export function formatSqlLiteral(
  value: string | null,
  colType: string | undefined,
  dialect: SqlDumpPayload['dialect'],
): string {
  if (value === null) return 'NULL';
  const trimmed = value.trim();

  if (isBooleanSqlType(colType)) {
    const low = trimmed.toLowerCase();
    if (low === 'true' || low === '1') return 'TRUE';
    if (low === 'false' || low === '0') return 'FALSE';
  }

  if (isNumericSqlType(colType) && /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
    return trimmed;
  }

  let escaped = value.replaceAll('\'', '\'\'');
  if (dialect === 'mysql-mariadb' || dialect === 'unknown') {
    escaped = escaped.replaceAll('\\', '\\\\');
  }
  escaped = escaped
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n');
  return `'${escaped}'`;
}

export function formatColumnDefSql(
  col: SqliteColumnDefDto,
  dialect: SqlDumpPayload['dialect'],
): string {
  const parts: string[] = [quoteSqlIdent(col.name, dialect), (col.type?.trim() || 'TEXT')];
  if (col.notNull) parts.push('NOT NULL');
  if (col.autoIncrement) {
    parts.push(dialect === 'mysql-mariadb' ? 'AUTO_INCREMENT' : 'AUTOINCREMENT');
  }
  if (col.primaryKey) parts.push('PRIMARY KEY');
  if (col.unique) parts.push('UNIQUE');
  if (col.defaultValue !== undefined && col.defaultValue.trim() !== '') {
    const defTrim = col.defaultValue.trim();
    const isRawDefault =
      /^NULL$/i.test(defTrim) ||
      /^CURRENT_(?:TIMESTAMP|DATE|TIME)$/i.test(defTrim) ||
      /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(defTrim) ||
      (defTrim.startsWith('\'') && defTrim.endsWith('\''));
    parts.push(`DEFAULT ${isRawDefault ? defTrim : formatSqlLiteral(defTrim, col.type, dialect)}`);
  }
  return parts.join(' ');
}

export function applySqlDumpMutation(
  rawSql: string,
  payload: SqlDumpPayload,
  mutation: SqlDumpMutation,
): { nextSql: string; error?: string } {
  if (mutation.op === 'replaceSource') {
    return { nextSql: mutation.content };
  }

  if (mutation.op === 'createTable') {
    const tableName = mutation.tableName.trim();
    if (!tableName) {
      return { nextSql: rawSql, error: 'Table name is required.' };
    }
    const cols = mutation.columns.filter((c) => c.name.trim().length > 0);
    if (cols.length === 0) {
      return { nextSql: rawSql, error: 'At least one column is required.' };
    }
    const lines = cols.map((c) => `  ${formatColumnDefSql(c, payload.dialect)}`);
    const ddl = `CREATE TABLE ${quoteSqlIdent(tableName, payload.dialect)} (\n${lines.join(',\n')}\n);`;
    const sep = rawSql.endsWith('\n') ? '\n' : '\n\n';
    return { nextSql: `${rawSql}${sep}${ddl}\n` };
  }

  const table = payload.tables.find((t) => t.name.toLowerCase() === mutation.tableName.toLowerCase());
  if (!table) {
    return { nextSql: rawSql, error: `Table "${mutation.tableName}" not found in SQL dump.` };
  }

  if (mutation.op === 'updateCell') {
    const rowSpan = table.sampleRowSpans?.[mutation.rowIndex];
    const cellSpan = rowSpan?.cellSpans[mutation.colIndex];
    if (!cellSpan || cellSpan.start < 0 || cellSpan.end > rawSql.length || cellSpan.start > cellSpan.end) {
      return {
        nextSql: rawSql,
        error: 'This row cannot be edited inline (e.g. PostgreSQL COPY block) — edit it directly in the SQL Source tab.',
      };
    }
    const colName = table.sampleColumns[mutation.colIndex];
    const colDef = table.columns.find((c) => c.name.toLowerCase() === (colName ?? '').toLowerCase());
    const literal = formatSqlLiteral(mutation.value, colDef?.type, payload.dialect);
    return {
      nextSql: rawSql.slice(0, cellSpan.start) + literal + rawSql.slice(cellSpan.end),
    };
  }

  if (mutation.op === 'deleteRow') {
    const rowSpan = table.sampleRowSpans?.[mutation.rowIndex];
    if (!rowSpan) {
      return {
        nextSql: rawSql,
        error: 'This row cannot be deleted inline — edit it directly in the SQL Source tab.',
      };
    }

    if (rowSpan.rowCountInStmt <= 1) {
      let delStart = rowSpan.stmtStart;
      let delEnd = rowSpan.stmtDelimiterEnd;
      while (delEnd < rawSql.length && (rawSql[delEnd] === ' ' || rawSql[delEnd] === '\t')) delEnd++;
      if (rawSql[delEnd] === '\r') delEnd++;
      if (rawSql[delEnd] === '\n') delEnd++;
      while (delStart > 0 && (rawSql[delStart - 1] === ' ' || rawSql[delStart - 1] === '\t')) delStart--;
      return { nextSql: rawSql.slice(0, delStart) + rawSql.slice(delEnd) };
    }

    if (rowSpan.nextCommaPos !== undefined) {
      let delEnd = rowSpan.nextCommaPos + 1;
      while (delEnd < rawSql.length && (rawSql[delEnd] === ' ' || rawSql[delEnd] === '\t')) delEnd++;
      if (rawSql[delEnd] === '\r') delEnd++;
      if (rawSql[delEnd] === '\n') delEnd++;
      return { nextSql: rawSql.slice(0, rowSpan.tupleStart) + rawSql.slice(delEnd) };
    }

    if (rowSpan.prevCommaPos !== undefined) {
      return { nextSql: rawSql.slice(0, rowSpan.prevCommaPos) + rawSql.slice(rowSpan.tupleEnd) };
    }

    return { nextSql: rawSql, error: 'Unable to locate tuple boundaries for deletion.' };
  }

  if (mutation.op === 'insertRow') {
    const cols = table.sampleColumns.length > 0 ? table.sampleColumns : table.columns.map((c) => c.name);
    if (cols.length === 0) {
      return { nextSql: rawSql, error: 'Table has no columns.' };
    }
    const quotedCols = cols.map((c) => quoteSqlIdent(c, payload.dialect)).join(', ');
    const formattedVals = cols
      .map((colName) => {
        const colDef = table.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
        const rawVal = Object.prototype.hasOwnProperty.call(mutation.values, colName)
          ? mutation.values[colName]
          : null;
        return formatSqlLiteral(rawVal, colDef?.type, payload.dialect);
      })
      .join(', ');

    const insertStmt = `INSERT INTO ${quoteSqlIdent(table.name, payload.dialect)} (${quotedCols}) VALUES (${formattedVals});`;
    const anchor = table.lastInsertEnd ?? (table.ddlSpan ? Math.min(rawSql.length, table.ddlSpan.end + 1) : rawSql.length);
    const before = rawSql.slice(0, anchor);
    const after = rawSql.slice(anchor);
    const prefix = before.length === 0 || before.endsWith('\n') ? '' : '\n';
    const suffix = after.length === 0 || after.startsWith('\n') || after.startsWith('\r') ? '' : '\n';
    return {
      nextSql: `${before}${prefix}${insertStmt}\n${suffix}${after}`,
    };
  }

  if (mutation.op === 'updateTableDdl') {
    if (!table.ddlSpan) {
      return { nextSql: rawSql, error: 'Cannot locate CREATE TABLE span — edit it in the SQL Source tab.' };
    }
    const trimmed = mutation.ddl.trim().replace(/;\s*$/, '');
    if (!trimmed) {
      return { nextSql: rawSql, error: 'DDL cannot be empty.' };
    }
    return {
      nextSql: rawSql.slice(0, table.ddlSpan.start) + trimmed + rawSql.slice(table.ddlSpan.end),
    };
  }

  if (mutation.op === 'addColumn') {
    const colName = mutation.column.name.trim();
    if (!colName) {
      return { nextSql: rawSql, error: 'Column name is required.' };
    }
    const alterStmt = `ALTER TABLE ${quoteSqlIdent(table.name, payload.dialect)} ADD COLUMN ${formatColumnDefSql(mutation.column, payload.dialect)};`;
    const anchor = table.ddlSpan ? Math.min(rawSql.length, table.ddlSpan.end + 1) : rawSql.length;
    const before = rawSql.slice(0, anchor);
    const after = rawSql.slice(anchor);
    const prefix = before.length === 0 || before.endsWith('\n') ? '' : '\n';
    return {
      nextSql: `${before}${prefix}${alterStmt}\n${after}`,
    };
  }

  return { nextSql: rawSql, error: 'Unsupported SQL dump mutation.' };
}
