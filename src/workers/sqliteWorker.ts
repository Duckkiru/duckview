// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { parentPort } from 'node:worker_threads';
import { existsSync, readFileSync } from 'node:fs';
import { foldVietnameseAccents, splitOrClauses, tokenizeSearchClause } from '../core/textSearch';

type SqlBindValue = number | string | Uint8Array | null;

interface SqlJsStatement {
  bind(values?: SqlBindValue[] | Record<string, SqlBindValue>): boolean;
  step(): boolean;
  get(): unknown[];
  getColumnNames(): string[];
  free(): boolean;
}

interface SqlJsQueryResult {
  columns: string[];
  values: unknown[][];
}

interface SqlJsDatabase {
  run(sql: string, params?: SqlBindValue[] | Record<string, SqlBindValue>): SqlJsDatabase;
  exec(sql: string): SqlJsQueryResult[];
  prepare(sql: string, params?: SqlBindValue[] | Record<string, SqlBindValue>): SqlJsStatement;
  iterateStatements(sql: string): IterableIterator<SqlJsStatement>;
  getRowsModified(): number;
  export(): Uint8Array;
  close(): void;
  create_function?: (name: string, fn: (...args: unknown[]) => unknown) => void;
}

interface SqlJsInitOptions {
  wasmBinary?: Uint8Array;
  locateFile?: (file: string, prefix?: string) => string;
}

interface SqlJsStatic {
  Database: new (data?: ArrayLike<number> | Uint8Array | null) => SqlJsDatabase;
}

type SqlJsInitFn = (config?: SqlJsInitOptions) => Promise<SqlJsStatic>;
type SqlJsModuleExport = SqlJsInitFn | { default?: SqlJsInitFn };

export type SqliteObjectType = 'table' | 'view';

export interface SqliteTableSummary {
  name: string;
  type: SqliteObjectType;
  rowCount: number;
  isWithoutRowid: boolean;
}

export interface SqliteOverview {
  sqliteVersion: string;
  userVersion: number;
  schemaVersion: number;
  encoding: string;
  pageSize: number;
  pageCount: number;
  journalMode: string;
  foreignKeysEnabled: boolean;
  tableCount: number;
  viewCount: number;
  indexCount: number;
  triggerCount: number;
  hasTriggers: boolean;
  tables: SqliteTableSummary[];
}

export interface SqliteColumnInfo {
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  pk: number;
}

export interface SqliteForeignKeyInfo {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
  onUpdate: string;
  onDelete: string;
  match: string;
}

export interface SqliteIndexInfo {
  name: string;
  unique: boolean;
  origin: string;
  partial: boolean;
  columns: string[];
  sql: string | null;
}

export interface SqliteTriggerInfo {
  name: string;
  tableName: string;
  sql: string | null;
}

export interface SqliteWritableOps {
  canInsert: boolean;
  canUpdate: boolean;
  canDelete: boolean;
}

export interface SqliteStructure {
  name: string;
  objectType: SqliteObjectType;
  ddl: string | null;
  isWithoutRowid: boolean;
  columns: SqliteColumnInfo[];
  foreignKeys: SqliteForeignKeyInfo[];
  indexes: SqliteIndexInfo[];
  triggers: SqliteTriggerInfo[];
  writableOps: SqliteWritableOps;
}

export interface SqliteBrowseOptions {
  offset?: number;
  limit?: number;
  filter?: string;
  filterCol?: string;
  sortCol?: string;
  sortAsc?: boolean;
}

export interface SqliteBrowseResult {
  name: string;
  objectType: SqliteObjectType;
  isWithoutRowid: boolean;
  hasRowidColumn: boolean;
  rowidColumn: string | null;
  pkColumns: string[];
  columns: string[];
  rows: unknown[][];
  offset: number;
  limit: number;
  totalRows: number;
  truncated: boolean;
}

export interface SqliteRunSqlResult {
  columns: string[];
  rows: unknown[][];
  totalRowsReturned: number;
  truncated: boolean;
  rowsModified: number;
  totalChangesDelta: number;
  hasTriggers: boolean;
}

export interface SqlitePkPredicate {
  col: string;
  val: unknown;
}

export interface SqliteUpdateCellParams {
  table: string;
  column: string;
  value: unknown;
  isWithoutRowid: boolean;
  rowid?: number | string;
  pkWhere?: SqlitePkPredicate[];
}

export interface SqliteInsertRowParams {
  table: string;
  values: Record<string, unknown>;
}

export interface SqliteDeleteRowsParams {
  table: string;
  isWithoutRowid: boolean;
  rowids?: Array<number | string>;
  pkRows?: SqlitePkPredicate[][];
}

export interface SqliteMutationResult {
  rowsModified: number;
  totalChangesDelta: number;
  hasTriggers: boolean;
  lastInsertRowid?: number | null;
}

export interface SqliteForeignKeyViolation {
  table: string;
  rowid: number | string | null;
  parent: string;
  fkid: number;
}

export interface SqliteIntegrityCheckResult {
  ok: boolean;
  integrityMessages: string[];
  foreignKeyViolations: SqliteForeignKeyViolation[];
}

export interface SqliteColumnDefinition {
  name: string;
  type?: string;
  notNull?: boolean;
  primaryKey?: boolean;
  autoIncrement?: boolean;
  unique?: boolean;
  defaultValue?: string;
}

export type SqliteAlterStructureParams =
  | {
      action: 'createTable';
      table: string;
      columns: SqliteColumnDefinition[];
      withoutRowid?: boolean;
      ifNotExists?: boolean;
    }
  | {
      action: 'dropTable';
      table: string;
      ifExists?: boolean;
    }
  | {
      action: 'addColumn';
      table: string;
      column: SqliteColumnDefinition;
    }
  | {
      action: 'dropColumn';
      table: string;
      column: string;
    }
  | {
      action: 'createIndex';
      indexName: string;
      table: string;
      columns: string[];
      unique?: boolean;
      ifNotExists?: boolean;
    }
  | {
      action: 'dropIndex';
      indexName: string;
      ifExists?: boolean;
    };

export interface SqliteOpenResult {
  opened: true;
  editMode: boolean;
  queryOnly: boolean;
}

export interface SqliteEditModeResult {
  editMode: boolean;
  queryOnly: boolean;
}

export interface SqliteErdColumn {
  name: string;
  type: string;
  isPk: boolean;
  isFk: boolean;
  notNull: boolean;
}

export interface SqliteErdTable {
  name: string;
  type: SqliteObjectType;
  rowCount: number;
  isWithoutRowid: boolean;
  columns: SqliteErdColumn[];
}

export interface SqliteErdEdge {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  onDelete?: string;
  onUpdate?: string;
  isSelfRef: boolean;
}

export interface SqliteErdResult {
  tables: SqliteErdTable[];
  edges: SqliteErdEdge[];
}

export type SqliteWorkerRequest =
  | { id: number | string; op: 'open'; bytes: Uint8Array; wasmPath: string }
  | { id: number | string; op: 'setEditMode'; enabled: boolean }
  | { id: number | string; op: 'getOverview' }
  | { id: number | string; op: 'getStructure'; name: string }
  | { id: number | string; op: 'getErd' }
  | { id: number | string; op: 'browse'; name: string; options?: SqliteBrowseOptions }
  | { id: number | string; op: 'runSql'; sql: string; maxRows?: number }
  | ({ id: number | string; op: 'updateCell' } & SqliteUpdateCellParams)
  | ({ id: number | string; op: 'insertRow' } & SqliteInsertRowParams)
  | ({ id: number | string; op: 'deleteRows' } & SqliteDeleteRowsParams)
  | { id: number | string; op: 'runIntegrityCheck' }
  | { id: number | string; op: 'alterStructure'; params: SqliteAlterStructureParams }
  | { id: number | string; op: 'exportBytes' }
  | { id: number | string; op: 'close' };

export type SqliteWorkerResponse =
  | { id: number | string; ok: true; result: unknown }
  | { id: number | string; ok: false; error: string; errorName: string };

const MAX_BROWSE_LIMIT = 500;
const DEFAULT_BROWSE_LIMIT = 200;
const MAX_SQL_ROWS_CAP = 5000;
const DEFAULT_SQL_MAX_ROWS = 500;
const ROWID_ALIAS = '_ufv_rowid';

const FORBIDDEN_SQL_PATTERN = /\b(?:ATTACH|DETACH|LOAD_EXTENSION)\b/i;
const FORBIDDEN_WRITABLE_SCHEMA_PATTERN = /\bPRAGMA\s+(?:[A-Za-z0-9_]+\.)?writable_schema\s*(?:=|\()/i;
const FORBIDDEN_TRUSTED_SCHEMA_ON_PATTERN =
  /\bPRAGMA\s+(?:[A-Za-z0-9_]+\.)?trusted_schema\s*(?:=|\()\s*(?:ON|1|TRUE|YES)\b/i;
const FORBIDDEN_QUERY_ONLY_OFF_PATTERN =
  /\bPRAGMA\s+(?:[A-Za-z0-9_]+\.)?query_only\s*(?:=|\()\s*(?:OFF|0|FALSE|NO)\b/i;
const SAFE_COLUMN_TYPE_PATTERN = /^[A-Za-z0-9_]+(?:\s+[A-Za-z0-9_]+)*(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?$/;

const WITHOUT_ROWID_PATTERN = /\bWITHOUT\s+ROWID\b/i;
const INSTEAD_OF_INSERT_PATTERN = /\bINSTEAD\s+OF\s+INSERT\b/i;
const INSTEAD_OF_UPDATE_PATTERN = /\bINSTEAD\s+OF\s+UPDATE\b/i;
const INSTEAD_OF_DELETE_PATTERN = /\bINSTEAD\s+OF\s+DELETE\b/i;

const sqlJsCache = new Map<string, Promise<SqlJsStatic>>();

function loadSqlJs(wasmPath: string): Promise<SqlJsStatic> {
  const existing = sqlJsCache.get(wasmPath);
  if (existing) return existing;

  const initPromise = (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('sql.js') as SqlJsModuleExport;
    const initSqlJs = typeof mod === 'function' ? mod : mod.default;
    if (typeof initSqlJs !== 'function') {
      throw new Error('Failed to load sql.js initializer.');
    }
    const options: SqlJsInitOptions = {
      locateFile: () => wasmPath,
    };
    if (wasmPath && existsSync(wasmPath)) {
      options.wasmBinary = new Uint8Array(readFileSync(wasmPath));
    }
    return initSqlJs(options);
  })();

  sqlJsCache.set(wasmPath, initPromise);
  initPromise.catch(() => {
    sqlJsCache.delete(wasmPath);
  });
  return initPromise;
}

function stripSqlCommentsAndLiterals(sql: string): string {
  const len = sql.length;
  let out = '';
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    if (ch === '-' && next === '-') {
      out += '  ';
      i += 2;
      while (i < len && sql[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len) {
        if (sql[i] === '*' && i + 1 < len && sql[i + 1] === '/') {
          out += '  ';
          i += 2;
          break;
        }
        out += sql[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    if (ch === "'") {
      out += ' ';
      i++;
      while (i < len) {
        if (sql[i] === "'") {
          if (i + 1 < len && sql[i + 1] === "'") {
            out += '  ';
            i += 2;
            continue;
          }
          out += ' ';
          i++;
          break;
        }
        out += sql[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    if (ch === '"' || ch === '`') {
      const quote = ch;
      out += ' ';
      i++;
      while (i < len) {
        if (sql[i] === quote) {
          if (i + 1 < len && sql[i + 1] === quote) {
            out += '  ';
            i += 2;
            continue;
          }
          out += ' ';
          i++;
          break;
        }
        out += sql[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    if (ch === '[') {
      out += ' ';
      i++;
      while (i < len) {
        if (sql[i] === ']') {
          out += ' ';
          i++;
          break;
        }
        out += sql[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function isWithoutRowidSql(createSql: string | null | undefined): boolean {
  if (!createSql) return false;
  return WITHOUT_ROWID_PATTERN.test(stripSqlCommentsAndLiterals(createSql));
}

function quoteIdent(name: string): string {
  if (!name || name.includes('\0')) {
    throw new Error('Invalid SQLite identifier.');
  }
  return `"${name.replace(/"/g, '""')}"`;
}

function escapeLikePattern(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function normalizeBindValue(value: unknown): SqlBindValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'bigint') {
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(value);
    }
    return value.toString();
  }
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  return String(value);
}

function buildColumnDefSql(col: SqliteColumnDefinition, allowPkAndAutoInc: boolean): string {
  const parts = [quoteIdent(col.name)];
  if (col.type && col.type.trim().length > 0) {
    const cleanType = col.type.trim();
    if (!SAFE_COLUMN_TYPE_PATTERN.test(cleanType)) {
      throw new Error(`Invalid SQLite column type: ${cleanType}`);
    }
    parts.push(cleanType);
  }
  if (allowPkAndAutoInc && col.primaryKey) {
    parts.push('PRIMARY KEY');
    if (col.autoIncrement) {
      parts.push('AUTOINCREMENT');
    }
  }
  if (col.notNull) {
    parts.push('NOT NULL');
  }
  if (allowPkAndAutoInc && col.unique) {
    parts.push('UNIQUE');
  }
  if (col.defaultValue !== undefined && col.defaultValue.trim().length > 0) {
    const def = col.defaultValue.trim();
    const stripped = stripSqlCommentsAndLiterals(def);
    if (stripped.includes(';') || def.includes('--') || def.includes('/*')) {
      throw new Error(`Invalid SQLite DEFAULT expression: ${def}`);
    }
    parts.push(`DEFAULT ${def}`);
  }
  return parts.join(' ');
}

interface ObjectMeta {
  name: string;
  objectType: SqliteObjectType;
  ddl: string | null;
  isWithoutRowid: boolean;
  triggers: SqliteTriggerInfo[];
}

export class SqliteEngine {
  private db: SqlJsDatabase | null = null;
  private editMode = false;
  private hasFoldFn = false;

  async open(bytes: Uint8Array, wasmPath: string): Promise<SqliteOpenResult> {
    this.close();
    const SQL = await loadSqlJs(wasmPath);
    const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const db = input.byteLength > 0 ? new SQL.Database(input) : new SQL.Database();
    try {
      db.run('PRAGMA query_only = ON;');
      db.run('PRAGMA trusted_schema = OFF;');
      this.hasFoldFn = false;
      if (typeof db.create_function === 'function') {
        try {
          db.create_function('ufv_fold', (v: unknown) =>
            v === null || v === undefined ? '' : foldVietnameseAccents(String(v)),
          );
          this.hasFoldFn = true;
        } catch {
          this.hasFoldFn = false;
        }
      }
      this.db = db;
      this.editMode = false;
      return {
        opened: true,
        editMode: false,
        queryOnly: this.readScalarNumber('PRAGMA query_only;', 1) === 1,
      };
    } catch (err) {
      try {
        db.close();
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  setEditMode(enabled: boolean): SqliteEditModeResult {
    const db = this.requireDb();
    if (enabled) {
      db.run('PRAGMA query_only = OFF;');
      this.editMode = true;
    } else {
      db.run('PRAGMA query_only = ON;');
      db.run('PRAGMA trusted_schema = OFF;');
      this.editMode = false;
    }
    return {
      editMode: this.editMode,
      queryOnly: this.readScalarNumber('PRAGMA query_only;', enabled ? 0 : 1) === 1,
    };
  }

  getOverview(): SqliteOverview {
    const db = this.requireDb();
    const sqliteVersion = this.readScalarString('SELECT sqlite_version();', 'unknown');
    const userVersion = this.readScalarNumber('PRAGMA user_version;', 0);
    const schemaVersion = this.readScalarNumber('PRAGMA schema_version;', 0);
    const encoding = this.readScalarString('PRAGMA encoding;', 'UTF-8');
    const pageSize = this.readScalarNumber('PRAGMA page_size;', 0);
    const pageCount = this.readScalarNumber('PRAGMA page_count;', 0);
    const journalMode = this.readScalarString('PRAGMA journal_mode;', 'unknown');
    const foreignKeysEnabled = this.readScalarNumber('PRAGMA foreign_keys;', 0) === 1;

    const indexCount = this.readScalarNumber(
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%';",
      0,
    );
    const triggerCount = this.readScalarNumber(
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger';",
      0,
    );

    const objectsRes = db.exec(
      "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name COLLATE NOCASE;",
    );
    const tables: SqliteTableSummary[] = [];
    let tableCount = 0;
    let viewCount = 0;

    for (const row of objectsRes[0]?.values ?? []) {
      const name = String(row[0]);
      const type = String(row[1]) === 'view' ? 'view' : 'table';
      const ddl = row[2] === null || row[2] === undefined ? null : String(row[2]);
      const isWithoutRowid = type === 'table' && isWithoutRowidSql(ddl);
      let rowCount = -1;
      try {
        rowCount = this.readScalarNumber(`SELECT COUNT(*) FROM ${quoteIdent(name)};`, -1);
      } catch {
        rowCount = -1;
      }
      if (type === 'table') tableCount++;
      else viewCount++;
      tables.push({ name, type, rowCount, isWithoutRowid });
    }

    return {
      sqliteVersion,
      userVersion,
      schemaVersion,
      encoding,
      pageSize,
      pageCount,
      journalMode,
      foreignKeysEnabled,
      tableCount,
      viewCount,
      indexCount,
      triggerCount,
      hasTriggers: triggerCount > 0,
      tables,
    };
  }

  getStructure(name: string): SqliteStructure {
    const db = this.requireDb();
    const meta = this.getObjectMeta(name);
    const columns = this.readTableColumns(meta.name);

    const fkRes = db.exec(`PRAGMA foreign_key_list(${quoteIdent(meta.name)});`);
    const foreignKeys: SqliteForeignKeyInfo[] = (fkRes[0]?.values ?? []).map((row) => ({
      id: Number(row[0]),
      seq: Number(row[1]),
      table: String(row[2]),
      from: String(row[3]),
      to: row[4] === null || row[4] === undefined ? null : String(row[4]),
      onUpdate: String(row[5] ?? ''),
      onDelete: String(row[6] ?? ''),
      match: String(row[7] ?? ''),
    }));

    const indexes: SqliteIndexInfo[] = [];
    if (meta.objectType === 'table') {
      const idxListRes = db.exec(`PRAGMA index_list(${quoteIdent(meta.name)});`);
      for (const row of idxListRes[0]?.values ?? []) {
        const idxName = String(row[1]);
        const idxInfoRes = db.exec(`PRAGMA index_info(${quoteIdent(idxName)});`);
        const idxColumns = (idxInfoRes[0]?.values ?? []).map((c) =>
          c[2] === null || c[2] === undefined ? '' : String(c[2]),
        );
        const idxSql = this.readSingleStringParam(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ? LIMIT 1;",
          [idxName],
        );
        indexes.push({
          name: idxName,
          unique: Number(row[2]) === 1,
          origin: String(row[3] ?? ''),
          partial: Number(row[4]) === 1,
          columns: idxColumns,
          sql: idxSql,
        });
      }
    }

    return {
      name: meta.name,
      objectType: meta.objectType,
      ddl: meta.ddl,
      isWithoutRowid: meta.isWithoutRowid,
      columns,
      foreignKeys,
      indexes,
      triggers: meta.triggers,
      writableOps: this.computeWritableOps(meta.objectType, meta.triggers),
    };
  }

  getErd(): SqliteErdResult {
    const db = this.requireDb();
    const objectsRes = db.exec(
      "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name COLLATE NOCASE;",
    );
    const tables: SqliteErdTable[] = [];
    const edges: SqliteErdEdge[] = [];

    for (const row of objectsRes[0]?.values ?? []) {
      const name = String(row[0]);
      const type: SqliteObjectType = String(row[1]) === 'view' ? 'view' : 'table';
      const ddl = row[2] === null || row[2] === undefined ? null : String(row[2]);
      const isWithoutRowid = type === 'table' && isWithoutRowidSql(ddl);
      let rowCount = -1;
      try {
        rowCount = this.readScalarNumber(`SELECT COUNT(*) FROM ${quoteIdent(name)};`, -1);
      } catch {
        rowCount = -1;
      }

      const rawCols = this.readTableColumns(name);
      const fkColSet = new Set<string>();
      if (type === 'table') {
        const fkRes = db.exec(`PRAGMA foreign_key_list(${quoteIdent(name)});`);
        for (const fkRow of fkRes[0]?.values ?? []) {
          const id = Number(fkRow[0]);
          const seq = Number(fkRow[1]);
          const toTable = String(fkRow[2]);
          const fromColumn = String(fkRow[3]);
          const toColumn = fkRow[4] === null || fkRow[4] === undefined ? 'id' : String(fkRow[4]);
          const onUpdate = fkRow[5] ? String(fkRow[5]) : undefined;
          const onDelete = fkRow[6] ? String(fkRow[6]) : undefined;
          fkColSet.add(fromColumn.toLowerCase());
          edges.push({
            id: `${name}.${fromColumn}->${toTable}.${toColumn}#${id}_${seq}`,
            fromTable: name,
            fromColumn,
            toTable,
            toColumn,
            onUpdate,
            onDelete,
            isSelfRef: name.toLowerCase() === toTable.toLowerCase(),
          });
        }
      }

      tables.push({
        name,
        type,
        rowCount,
        isWithoutRowid,
        columns: rawCols.map((c) => ({
          name: c.name,
          type: c.type || 'ANY',
          isPk: c.pk > 0,
          isFk: fkColSet.has(c.name.toLowerCase()),
          notNull: c.notNull,
        })),
      });
    }

    return { tables, edges };
  }

  browse(name: string, options: SqliteBrowseOptions = {}): SqliteBrowseResult {
    const db = this.requireDb();
    const meta = this.getObjectMeta(name);
    const colInfos = this.readTableColumns(meta.name);
    const colNames = colInfos.map((c) => c.name);
    const pkColumns = colInfos
      .filter((c) => c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((c) => c.name);

    const hasRowidColumn = meta.objectType === 'table' && !meta.isWithoutRowid;
    const requestedLimit = options.limit ?? DEFAULT_BROWSE_LIMIT;
    const limit = Math.max(1, Math.min(MAX_BROWSE_LIMIT, Math.floor(requestedLimit)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));

    const whereParams: SqlBindValue[] = [];
    let whereSql = '';
    const filter = options.filter?.trim() ?? '';
    if (filter.length > 0 && colNames.length > 0) {
      let targetCols = colNames;
      if (options.filterCol) {
        const matched = colNames.find((c) => c.toLowerCase() === options.filterCol!.toLowerCase());
        if (matched) targetCols = [matched];
      }

      const orClauses = splitOrClauses(filter);
      const orSqlParts: string[] = [];
      for (const clause of orClauses) {
        const tokens = tokenizeSearchClause(clause);
        const andSqlParts: string[] = [];
        for (const rawTok of tokens) {
          let negated = false;
          let tok = rawTok;
          if (tok.startsWith('-') && tok.length > 1) {
            negated = true;
            tok = tok.slice(1);
          }
          if (!tok) continue;
          const pattern = `%${escapeLikePattern(this.hasFoldFn ? foldVietnameseAccents(tok) : tok)}%`;
          const colPreds = targetCols.map((c) => {
            whereParams.push(pattern);
            return this.hasFoldFn
              ? `ufv_fold(CAST(${quoteIdent(c)} AS TEXT)) LIKE ? ESCAPE '\\'`
              : `CAST(${quoteIdent(c)} AS TEXT) LIKE ? ESCAPE '\\'`;
          });
          const groupSql = `(${colPreds.join(' OR ')})`;
          andSqlParts.push(negated ? `NOT ${groupSql}` : groupSql);
        }
        if (andSqlParts.length > 0) {
          orSqlParts.push(`(${andSqlParts.join(' AND ')})`);
        }
      }
      if (orSqlParts.length > 0) {
        whereSql = ` WHERE ${orSqlParts.join(' OR ')}`;
      }
    }

    let orderSql = '';
    if (options.sortCol) {
      const dir = options.sortAsc === false ? 'DESC' : 'ASC';
      if (hasRowidColumn && options.sortCol === ROWID_ALIAS) {
        orderSql = ` ORDER BY rowid ${dir}`;
      } else {
        const matchedCol = colNames.find((c) => c.toLowerCase() === options.sortCol!.toLowerCase());
        if (!matchedCol) {
          throw new Error(`Unknown sort column "${options.sortCol}" on "${meta.name}".`);
        }
        orderSql = ` ORDER BY ${quoteIdent(matchedCol)} ${dir}`;
      }
    }

    const totalRows = this.readScalarNumberParam(
      `SELECT COUNT(*) FROM ${quoteIdent(meta.name)}${whereSql};`,
      whereParams,
      0,
    );

    const selectCols = hasRowidColumn ? `rowid AS ${quoteIdent(ROWID_ALIAS)}, *` : '*';
    const sql = `SELECT ${selectCols} FROM ${quoteIdent(meta.name)}${whereSql}${orderSql} LIMIT ? OFFSET ?;`;
    const stmt = db.prepare(sql);
    try {
      stmt.bind([...whereParams, limit, offset]);
      const columns = stmt.getColumnNames();
      const rows: unknown[][] = [];
      while (stmt.step()) {
        rows.push(stmt.get());
        if (rows.length >= limit) break;
      }
      return {
        name: meta.name,
        objectType: meta.objectType,
        isWithoutRowid: meta.isWithoutRowid,
        hasRowidColumn,
        rowidColumn: hasRowidColumn ? ROWID_ALIAS : null,
        pkColumns,
        columns,
        rows,
        offset,
        limit,
        totalRows,
        truncated: offset + rows.length < totalRows,
      };
    } finally {
      stmt.free();
    }
  }

  runSql(sql: string, maxRows = DEFAULT_SQL_MAX_ROWS): SqliteRunSqlResult {
    const db = this.requireDb();
    if (!sql || sql.trim().length === 0) {
      throw new Error('SQL query is empty.');
    }

    const stripped = stripSqlCommentsAndLiterals(sql);
    if (FORBIDDEN_SQL_PATTERN.test(stripped)) {
      throw new Error('Blocked ATTACH / DETACH / LOAD_EXTENSION statements for security.');
    }
    if (FORBIDDEN_WRITABLE_SCHEMA_PATTERN.test(stripped)) {
      throw new Error('Blocked PRAGMA writable_schema for security.');
    }
    if (FORBIDDEN_TRUSTED_SCHEMA_ON_PATTERN.test(stripped)) {
      throw new Error('Blocked enabling PRAGMA trusted_schema for security.');
    }
    if (!this.editMode && FORBIDDEN_QUERY_ONLY_OFF_PATTERN.test(stripped)) {
      throw new Error('Blocked disabling PRAGMA query_only while in Read-Only mode.');
    }

    const cap = Math.max(1, Math.min(MAX_SQL_ROWS_CAP, Math.floor(maxRows)));
    const totalBefore = this.getTotalChanges();

    let columns: string[] = [];
    let rows: unknown[][] = [];
    let truncated = false;
    let ranDml = false;
    let lastDmlModified = 0;

    for (const stmt of db.iterateStatements(sql)) {
      const stmtCols = stmt.getColumnNames();
      if (stmtCols.length > 0) {
        const currentRows: unknown[][] = [];
        let currentTruncated = false;
        while (stmt.step()) {
          if (currentRows.length < cap) {
            currentRows.push(stmt.get());
          } else {
            currentTruncated = true;
            break;
          }
        }
        columns = stmtCols;
        rows = currentRows;
        truncated = currentTruncated;
      } else {
        while (stmt.step()) {
          // Consume non-SELECT statement execution
        }
        ranDml = true;
        lastDmlModified = db.getRowsModified();
      }
    }

    const totalChangesDelta = this.getTotalChanges() - totalBefore;
    const rowsModified = ranDml ? lastDmlModified : 0;
    const hasTriggers =
      this.readScalarNumber("SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger';", 0) > 0;

    return {
      columns,
      rows,
      totalRowsReturned: rows.length,
      truncated,
      rowsModified,
      totalChangesDelta,
      hasTriggers,
    };
  }

  updateCell(params: SqliteUpdateCellParams): SqliteMutationResult {
    const db = this.requireDb();
    const meta = this.getObjectMeta(params.table);
    const writableOps = this.computeWritableOps(meta.objectType, meta.triggers);
    if (!writableOps.canUpdate) {
      throw new Error(
        `Cannot update "${meta.name}": view has no INSTEAD OF UPDATE trigger.`,
      );
    }

    const validCols = new Set(this.readTableColumns(meta.name).map((c) => c.name));
    if (!validCols.has(params.column)) {
      throw new Error(`Column "${params.column}" does not exist on "${meta.name}".`);
    }

    const usePk = meta.isWithoutRowid || meta.objectType === 'view' || params.isWithoutRowid;
    const bindParams: SqlBindValue[] = [normalizeBindValue(params.value)];
    let whereSql: string;

    if (usePk) {
      if (!params.pkWhere || params.pkWhere.length === 0) {
        throw new Error(`Primary key predicates are required to update "${meta.name}".`);
      }
      const clauses = params.pkWhere.map((pred) => {
        if (!validCols.has(pred.col)) {
          throw new Error(`Key column "${pred.col}" does not exist on "${meta.name}".`);
        }
        bindParams.push(normalizeBindValue(pred.val));
        return `${quoteIdent(pred.col)} IS ?`;
      });
      whereSql = clauses.join(' AND ');
    } else {
      if (params.rowid === undefined || params.rowid === null) {
        throw new Error(`rowid is required to update regular table "${meta.name}".`);
      }
      bindParams.push(normalizeBindValue(params.rowid));
      whereSql = 'rowid = ?';
    }

    const totalBefore = this.getTotalChanges();
    db.run(
      `UPDATE ${quoteIdent(meta.name)} SET ${quoteIdent(params.column)} = ? WHERE ${whereSql};`,
      bindParams,
    );
    const rowsModified = db.getRowsModified();
    const totalChangesDelta = this.getTotalChanges() - totalBefore;

    return {
      rowsModified,
      totalChangesDelta,
      hasTriggers: meta.triggers.length > 0,
    };
  }

  insertRow(params: SqliteInsertRowParams): SqliteMutationResult {
    const db = this.requireDb();
    const meta = this.getObjectMeta(params.table);
    const writableOps = this.computeWritableOps(meta.objectType, meta.triggers);
    if (!writableOps.canInsert) {
      throw new Error(
        `Cannot insert into "${meta.name}": view has no INSTEAD OF INSERT trigger.`,
      );
    }

    const validCols = new Set(this.readTableColumns(meta.name).map((c) => c.name));
    const entries = Object.entries(params.values ?? {});
    for (const [col] of entries) {
      if (!validCols.has(col)) {
        throw new Error(`Column "${col}" does not exist on "${meta.name}".`);
      }
    }

    const totalBefore = this.getTotalChanges();
    if (entries.length === 0) {
      db.run(`INSERT INTO ${quoteIdent(meta.name)} DEFAULT VALUES;`);
    } else {
      const colList = entries.map(([col]) => quoteIdent(col)).join(', ');
      const placeholders = entries.map(() => '?').join(', ');
      const values = entries.map(([, val]) => normalizeBindValue(val));
      db.run(
        `INSERT INTO ${quoteIdent(meta.name)} (${colList}) VALUES (${placeholders});`,
        values,
      );
    }

    const rowsModified = db.getRowsModified();
    const totalChangesDelta = this.getTotalChanges() - totalBefore;
    const lastInsertRowid =
      meta.objectType === 'table' && !meta.isWithoutRowid
        ? this.readScalarNumber('SELECT last_insert_rowid();', 0)
        : null;

    return {
      rowsModified,
      totalChangesDelta,
      hasTriggers: meta.triggers.length > 0,
      lastInsertRowid,
    };
  }

  deleteRows(params: SqliteDeleteRowsParams): SqliteMutationResult {
    const db = this.requireDb();
    const meta = this.getObjectMeta(params.table);
    const writableOps = this.computeWritableOps(meta.objectType, meta.triggers);
    if (!writableOps.canDelete) {
      throw new Error(
        `Cannot delete from "${meta.name}": view has no INSTEAD OF DELETE trigger.`,
      );
    }

    const usePk = meta.isWithoutRowid || meta.objectType === 'view' || params.isWithoutRowid;
    const totalBefore = this.getTotalChanges();
    let rowsModified = 0;

    if (usePk) {
      const pkRows = params.pkRows ?? [];
      if (pkRows.length === 0) {
        return { rowsModified: 0, totalChangesDelta: 0, hasTriggers: meta.triggers.length > 0 };
      }
      const validCols = new Set(this.readTableColumns(meta.name).map((c) => c.name));
      this.runInTransaction(() => {
        for (const pkRow of pkRows) {
          if (!pkRow || pkRow.length === 0) {
            throw new Error(`Empty primary key predicate rejected when deleting from "${meta.name}".`);
          }
          const bindParams: SqlBindValue[] = [];
          const clauses = pkRow.map((pred) => {
            if (!validCols.has(pred.col)) {
              throw new Error(`Key column "${pred.col}" does not exist on "${meta.name}".`);
            }
            bindParams.push(normalizeBindValue(pred.val));
            return `${quoteIdent(pred.col)} IS ?`;
          });
          db.run(`DELETE FROM ${quoteIdent(meta.name)} WHERE ${clauses.join(' AND ')};`, bindParams);
          rowsModified += db.getRowsModified();
        }
      });
    } else {
      const rowids = params.rowids ?? [];
      if (rowids.length === 0) {
        return { rowsModified: 0, totalChangesDelta: 0, hasTriggers: meta.triggers.length > 0 };
      }
      this.runInTransaction(() => {
        for (const rowid of rowids) {
          db.run(`DELETE FROM ${quoteIdent(meta.name)} WHERE rowid = ?;`, [
            normalizeBindValue(rowid),
          ]);
          rowsModified += db.getRowsModified();
        }
      });
    }

    const totalChangesDelta = this.getTotalChanges() - totalBefore;
    return {
      rowsModified,
      totalChangesDelta,
      hasTriggers: meta.triggers.length > 0,
    };
  }

  runIntegrityCheck(): SqliteIntegrityCheckResult {
    const db = this.requireDb();
    const integrityRes = db.exec('PRAGMA integrity_check;');
    const integrityMessages = (integrityRes[0]?.values ?? []).map((r) => String(r[0]));

    const fkRes = db.exec('PRAGMA foreign_key_check;');
    const foreignKeyViolations: SqliteForeignKeyViolation[] = (fkRes[0]?.values ?? []).map((r) => ({
      table: String(r[0]),
      rowid: r[1] === null || r[1] === undefined ? null : (r[1] as number | string),
      parent: String(r[2]),
      fkid: Number(r[3]),
    }));

    const integrityOk =
      integrityMessages.length === 1 && integrityMessages[0].toLowerCase() === 'ok';
    return {
      ok: integrityOk && foreignKeyViolations.length === 0,
      integrityMessages,
      foreignKeyViolations,
    };
  }

  alterStructure(params: SqliteAlterStructureParams): { ok: true } {
    const db = this.requireDb();
    this.runInTransaction(() => {
      switch (params.action) {
        case 'createTable': {
          if (!params.columns || params.columns.length === 0) {
            throw new Error('createTable requires at least one column.');
          }
          const ifNotExists = params.ifNotExists ? 'IF NOT EXISTS ' : '';
          const colDefs = params.columns.map((c) => buildColumnDefSql(c, true)).join(', ');
          const withoutRowid = params.withoutRowid ? ' WITHOUT ROWID' : '';
          db.run(`CREATE TABLE ${ifNotExists}${quoteIdent(params.table)} (${colDefs})${withoutRowid};`);
          break;
        }
        case 'dropTable': {
          const ifExists = params.ifExists ? 'IF EXISTS ' : '';
          db.run(`DROP TABLE ${ifExists}${quoteIdent(params.table)};`);
          break;
        }
        case 'addColumn': {
          const colSql = buildColumnDefSql(params.column, false);
          db.run(`ALTER TABLE ${quoteIdent(params.table)} ADD COLUMN ${colSql};`);
          break;
        }
        case 'dropColumn': {
          db.run(`ALTER TABLE ${quoteIdent(params.table)} DROP COLUMN ${quoteIdent(params.column)};`);
          break;
        }
        case 'createIndex': {
          if (!params.columns || params.columns.length === 0) {
            throw new Error('createIndex requires at least one column.');
          }
          const unique = params.unique ? 'UNIQUE ' : '';
          const ifNotExists = params.ifNotExists ? 'IF NOT EXISTS ' : '';
          const cols = params.columns.map((c) => quoteIdent(c)).join(', ');
          db.run(
            `CREATE ${unique}INDEX ${ifNotExists}${quoteIdent(params.indexName)} ON ${quoteIdent(params.table)} (${cols});`,
          );
          break;
        }
        case 'dropIndex': {
          const ifExists = params.ifExists ? 'IF EXISTS ' : '';
          db.run(`DROP INDEX ${ifExists}${quoteIdent(params.indexName)};`);
          break;
        }
      }
    });
    return { ok: true };
  }

  exportBytes(): Uint8Array {
    return this.requireDb().export();
  }

  close(): void {
    const db = this.db;
    this.db = null;
    this.editMode = false;
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore double close
      }
    }
  }

  private requireDb(): SqlJsDatabase {
    if (!this.db) {
      throw new Error('SQLite database is not open.');
    }
    return this.db;
  }

  private runInTransaction(fn: () => void): void {
    const db = this.requireDb();
    db.run('BEGIN;');
    try {
      fn();
      db.run('COMMIT;');
    } catch (err) {
      try {
        db.run('ROLLBACK;');
      } catch {
        // Ignore if SQLite already rolled back
      }
      throw err;
    }
  }

  private getTotalChanges(): number {
    return this.readScalarNumber('SELECT total_changes();', 0);
  }

  private readScalarNumber(sql: string, fallback: number): number {
    const res = this.requireDb().exec(sql);
    const raw = res[0]?.values?.[0]?.[0];
    if (raw === undefined || raw === null) return fallback;
    const num = Number(raw);
    return Number.isFinite(num) ? num : fallback;
  }

  private readScalarString(sql: string, fallback: string): string {
    const res = this.requireDb().exec(sql);
    const raw = res[0]?.values?.[0]?.[0];
    return raw === undefined || raw === null ? fallback : String(raw);
  }

  private readScalarNumberParam(sql: string, params: SqlBindValue[], fallback: number): number {
    const stmt = this.requireDb().prepare(sql);
    try {
      stmt.bind(params);
      if (stmt.step()) {
        const raw = stmt.get()[0];
        if (raw !== undefined && raw !== null) {
          const num = Number(raw);
          return Number.isFinite(num) ? num : fallback;
        }
      }
      return fallback;
    } finally {
      stmt.free();
    }
  }

  private readSingleStringParam(sql: string, params: SqlBindValue[]): string | null {
    const stmt = this.requireDb().prepare(sql);
    try {
      stmt.bind(params);
      if (stmt.step()) {
        const raw = stmt.get()[0];
        return raw === undefined || raw === null ? null : String(raw);
      }
      return null;
    } finally {
      stmt.free();
    }
  }

  private readTableColumns(name: string): SqliteColumnInfo[] {
    const res = this.requireDb().exec(`PRAGMA table_info(${quoteIdent(name)});`);
    return (res[0]?.values ?? []).map((row) => ({
      cid: Number(row[0]),
      name: String(row[1]),
      type: String(row[2] ?? ''),
      notNull: Number(row[3]) === 1,
      defaultValue: row[4] === null || row[4] === undefined ? null : String(row[4]),
      pk: Number(row[5]),
    }));
  }

  private getObjectMeta(name: string): ObjectMeta {
    const db = this.requireDb();
    const stmt = db.prepare(
      "SELECT name, type, sql FROM sqlite_master WHERE name = ? COLLATE NOCASE AND type IN ('table', 'view') LIMIT 1;",
    );
    let objName: string;
    let objectType: SqliteObjectType;
    let ddl: string | null;
    try {
      stmt.bind([name]);
      if (!stmt.step()) {
        throw new Error(`Table or view "${name}" does not exist.`);
      }
      const row = stmt.get();
      objName = String(row[0]);
      objectType = String(row[1]) === 'view' ? 'view' : 'table';
      ddl = row[2] === null || row[2] === undefined ? null : String(row[2]);
    } finally {
      stmt.free();
    }

    const trigStmt = db.prepare(
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE ORDER BY name;",
    );
    const triggers: SqliteTriggerInfo[] = [];
    try {
      trigStmt.bind([objName]);
      while (trigStmt.step()) {
        const row = trigStmt.get();
        triggers.push({
          name: String(row[0]),
          tableName: String(row[1]),
          sql: row[2] === null || row[2] === undefined ? null : String(row[2]),
        });
      }
    } finally {
      trigStmt.free();
    }

    return {
      name: objName,
      objectType,
      ddl,
      isWithoutRowid: objectType === 'table' && isWithoutRowidSql(ddl),
      triggers,
    };
  }

  private computeWritableOps(
    objectType: SqliteObjectType,
    triggers: SqliteTriggerInfo[],
  ): SqliteWritableOps {
    if (objectType === 'table') {
      return { canInsert: true, canUpdate: true, canDelete: true };
    }
    let canInsert = false;
    let canUpdate = false;
    let canDelete = false;
    for (const trig of triggers) {
      if (!trig.sql) continue;
      const stripped = stripSqlCommentsAndLiterals(trig.sql);
      if (INSTEAD_OF_INSERT_PATTERN.test(stripped)) canInsert = true;
      if (INSTEAD_OF_UPDATE_PATTERN.test(stripped)) canUpdate = true;
      if (INSTEAD_OF_DELETE_PATTERN.test(stripped)) canDelete = true;
    }
    return { canInsert, canUpdate, canDelete };
  }
}

const workerEngine = new SqliteEngine();

async function dispatchWorkerRequest(req: SqliteWorkerRequest): Promise<unknown> {
  switch (req.op) {
    case 'open':
      return workerEngine.open(req.bytes, req.wasmPath);
    case 'setEditMode':
      return workerEngine.setEditMode(req.enabled);
    case 'getOverview':
      return workerEngine.getOverview();
    case 'getStructure':
      return workerEngine.getStructure(req.name);
    case 'getErd':
      return workerEngine.getErd();
    case 'browse':
      return workerEngine.browse(req.name, req.options);
    case 'runSql':
      return workerEngine.runSql(req.sql, req.maxRows);
    case 'updateCell':
      return workerEngine.updateCell(req);
    case 'insertRow':
      return workerEngine.insertRow(req);
    case 'deleteRows':
      return workerEngine.deleteRows(req);
    case 'runIntegrityCheck':
      return workerEngine.runIntegrityCheck();
    case 'alterStructure':
      return workerEngine.alterStructure(req.params);
    case 'exportBytes':
      return workerEngine.exportBytes();
    case 'close':
      workerEngine.close();
      return { closed: true };
  }
}

if (parentPort) {
  parentPort.on('message', async (req: SqliteWorkerRequest) => {
    try {
      const result = await dispatchWorkerRequest(req);
      const response: SqliteWorkerResponse = { id: req.id, ok: true, result };
      parentPort?.postMessage(response);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      const response: SqliteWorkerResponse = {
        id: req.id,
        ok: false,
        error: error.message,
        errorName: error.name,
      };
      parentPort?.postMessage(response);
    }
  });
}
