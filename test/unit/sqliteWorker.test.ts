// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteEngine } from '../../src/workers/sqliteWorker';

const WASM_PATH = resolve('node_modules/sql.js/dist/sql-wasm.wasm');

interface SqlJsTestDb {
  run(sql: string, params?: unknown[]): void;
  export(): Uint8Array;
  close(): void;
}

interface SqlJsTestStatic {
  Database: new () => SqlJsTestDb;
}

async function buildFixtureDbBytes(setup: (db: SqlJsTestDb) => void): Promise<Uint8Array> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const initSqlJs = require('sql.js') as (opts: { wasmBinary: Uint8Array }) => Promise<SqlJsTestStatic>;
  const SQL = await initSqlJs({ wasmBinary: new Uint8Array(readFileSync(WASM_PATH)) });
  const db = new SQL.Database();
  try {
    setup(db);
    return db.export();
  } finally {
    db.close();
  }
}

describe('SqliteEngine (sqliteWorker)', () => {
  const engines: SqliteEngine[] = [];

  const createEngine = async (setup: (db: SqlJsTestDb) => void): Promise<SqliteEngine> => {
    const bytes = await buildFixtureDbBytes(setup);
    const engine = new SqliteEngine();
    engines.push(engine);
    await engine.open(bytes, WASM_PATH);
    return engine;
  };

  afterEach(() => {
    while (engines.length > 0) {
      engines.pop()?.close();
    }
  });

  it('enforces PRAGMA query_only = ON by default and immediately after re-locking edit mode', async () => {
    const engine = await createEngine((db) => {
      db.run('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);');
      db.run("INSERT INTO items VALUES (1, 'one');");
    });

    expect(() => engine.runSql("INSERT INTO items VALUES (2, 'two');")).toThrow(/readonly/i);
    expect(() => engine.runSql('PRAGMA query_only = OFF;')).toThrow(/Read-Only/i);
    expect(() => engine.runSql("SELECT load_extension('evil');")).toThrow(/LOAD_EXTENSION/i);
    expect(() => engine.runSql("ATTACH DATABASE ':memory:' AS other;")).toThrow(/ATTACH/i);
    expect(() => engine.runSql('DETACH DATABASE other;')).toThrow(/DETACH/i);

    const unlocked = engine.setEditMode(true);
    expect(unlocked).toEqual({ editMode: true, queryOnly: false });

    const inserted = engine.insertRow({ table: 'items', values: { id: 2, name: 'two' } });
    expect(inserted.rowsModified).toBe(1);
    expect(inserted.lastInsertRowid).toBe(2);

    const relocked = engine.setEditMode(false);
    expect(relocked).toEqual({ editMode: false, queryOnly: true });

    expect(() =>
      engine.insertRow({ table: 'items', values: { id: 3, name: 'three' } }),
    ).toThrow(/readonly/i);
    expect(() =>
      engine.updateCell({ table: 'items', column: 'name', value: 'x', isWithoutRowid: false, rowid: 1 }),
    ).toThrow(/readonly/i);
    expect(() =>
      engine.deleteRows({ table: 'items', isWithoutRowid: false, rowids: [1] }),
    ).toThrow(/readonly/i);
  });

  it('updates and deletes only the targeted duplicate row in a no-PK table via _ufv_rowid', async () => {
    const engine = await createEngine((db) => {
      db.run('CREATE TABLE dupes (label TEXT, qty INTEGER);');
      db.run("INSERT INTO dupes VALUES ('same', 10), ('same', 10);");
    });
    engine.setEditMode(true);

    const initial = engine.browse('dupes');
    expect(initial.hasRowidColumn).toBe(true);
    expect(initial.rowidColumn).toBe('_ufv_rowid');
    expect(initial.columns).toEqual(['_ufv_rowid', 'label', 'qty']);
    expect(initial.rows).toHaveLength(2);
    const firstRowid = initial.rows[0][0] as number;
    const secondRowid = initial.rows[1][0] as number;
    expect(firstRowid).not.toBe(secondRowid);

    const upd = engine.updateCell({
      table: 'dupes',
      column: 'qty',
      value: 99,
      isWithoutRowid: false,
      rowid: secondRowid,
    });
    expect(upd.rowsModified).toBe(1);

    const afterUpdate = engine.browse('dupes');
    expect(afterUpdate.rows).toEqual([
      [firstRowid, 'same', 10],
      [secondRowid, 'same', 99],
    ]);

    const del = engine.deleteRows({
      table: 'dupes',
      isWithoutRowid: false,
      rowids: [secondRowid],
    });
    expect(del.rowsModified).toBe(1);

    const afterDelete = engine.browse('dupes');
    expect(afterDelete.rows).toEqual([[firstRowid, 'same', 10]]);
  });

  it('handles WITHOUT ROWID tables with composite primary keys via IS ?', async () => {
    const engine = await createEngine((db) => {
      db.run(
        "CREATE TABLE kv (tenant TEXT, k TEXT, v TEXT, note TEXT DEFAULT 'WITHOUT ROWID', PRIMARY KEY (tenant, k)) WITHOUT ROWID;",
      );
      db.run("INSERT INTO kv (tenant, k, v) VALUES ('t1', 'a', 'v1'), ('t1', 'b', 'v2');");
      db.run("CREATE TABLE comment_trap (note TEXT DEFAULT 'WITHOUT ROWID') /* WITHOUT ROWID */;");
    });
    engine.setEditMode(true);

    const trapStruct = engine.getStructure('comment_trap');
    expect(trapStruct.isWithoutRowid).toBe(false);

    const kvBrowse = engine.browse('kv');
    expect(kvBrowse.isWithoutRowid).toBe(true);
    expect(kvBrowse.hasRowidColumn).toBe(false);
    expect(kvBrowse.pkColumns).toEqual(['tenant', 'k']);
    expect(kvBrowse.columns).not.toContain('_ufv_rowid');

    const upd = engine.updateCell({
      table: 'kv',
      column: 'v',
      value: 'v2-updated',
      isWithoutRowid: true,
      pkWhere: [
        { col: 'tenant', val: 't1' },
        { col: 'k', val: 'b' },
      ],
    });
    expect(upd.rowsModified).toBe(1);

    expect(engine.browse('kv').rows).toEqual([
      ['t1', 'a', 'v1', 'WITHOUT ROWID'],
      ['t1', 'b', 'v2-updated', 'WITHOUT ROWID'],
    ]);

    const del = engine.deleteRows({
      table: 'kv',
      isWithoutRowid: true,
      pkRows: [
        [
          { col: 'tenant', val: 't1' },
          { col: 'k', val: 'a' },
        ],
      ],
    });
    expect(del.rowsModified).toBe(1);
    expect(engine.browse('kv').rows).toEqual([['t1', 'b', 'v2-updated', 'WITHOUT ROWID']]);
  });

  it('returns rowsModified === 0 when target row does not exist', async () => {
    const engine = await createEngine((db) => {
      db.run('CREATE TABLE notes (body TEXT);');
      db.run("INSERT INTO notes VALUES ('hello');");
    });
    engine.setEditMode(true);

    const updMiss = engine.updateCell({
      table: 'notes',
      column: 'body',
      value: 'ghost',
      isWithoutRowid: false,
      rowid: 9999,
    });
    expect(updMiss.rowsModified).toBe(0);
    expect(updMiss.totalChangesDelta).toBe(0);

    const delMiss = engine.deleteRows({
      table: 'notes',
      isWithoutRowid: false,
      rowids: [9999],
    });
    expect(delMiss.rowsModified).toBe(0);
    expect(delMiss.totalChangesDelta).toBe(0);
  });

  it('blocks writes on plain views and allows only matching INSTEAD OF triggers', async () => {
    const engine = await createEngine((db) => {
      db.run('CREATE TABLE base (id INTEGER PRIMARY KEY, val TEXT);');
      db.run("INSERT INTO base VALUES (1, 'alpha');");
      db.run('CREATE VIEW plain_view AS SELECT id, val FROM base;');
      db.run('CREATE VIEW updatable_view AS SELECT id, val FROM base;');
      db.run(
        'CREATE TRIGGER tr_upd_view INSTEAD OF UPDATE ON updatable_view BEGIN UPDATE base SET val = NEW.val WHERE id = OLD.id; END;',
      );
      db.run(
        "CREATE VIEW comment_view AS SELECT id, val, 'INSTEAD OF UPDATE' AS hint FROM base;",
      );
    });
    engine.setEditMode(true);

    expect(engine.getStructure('plain_view').writableOps).toEqual({
      canInsert: false,
      canUpdate: false,
      canDelete: false,
    });
    expect(engine.getStructure('comment_view').writableOps).toEqual({
      canInsert: false,
      canUpdate: false,
      canDelete: false,
    });
    expect(engine.getStructure('updatable_view').writableOps).toEqual({
      canInsert: false,
      canUpdate: true,
      canDelete: false,
    });

    expect(() => engine.insertRow({ table: 'plain_view', values: { id: 2, val: 'b' } })).toThrow(
      /INSTEAD OF INSERT/i,
    );
    expect(() =>
      engine.updateCell({
        table: 'plain_view',
        column: 'val',
        value: 'beta',
        isWithoutRowid: true,
        pkWhere: [{ col: 'id', val: 1 }],
      }),
    ).toThrow(/INSTEAD OF UPDATE/i);
    expect(() =>
      engine.deleteRows({
        table: 'plain_view',
        isWithoutRowid: true,
        pkRows: [[{ col: 'id', val: 1 }]],
      }),
    ).toThrow(/INSTEAD OF DELETE/i);

    expect(() =>
      engine.insertRow({ table: 'updatable_view', values: { id: 2, val: 'b' } }),
    ).toThrow(/INSTEAD OF INSERT/i);
    expect(() =>
      engine.deleteRows({
        table: 'updatable_view',
        isWithoutRowid: true,
        pkRows: [[{ col: 'id', val: 1 }]],
      }),
    ).toThrow(/INSTEAD OF DELETE/i);

    const upd = engine.updateCell({
      table: 'updatable_view',
      column: 'val',
      value: 'beta',
      isWithoutRowid: true,
      pkWhere: [{ col: 'id', val: 1 }],
    });
    expect(upd.hasTriggers).toBe(true);
    expect(upd.totalChangesDelta).toBe(1);
    expect(engine.browse('base').rows).toEqual([[1, 1, 'beta']]);
  });

  it('reports hasTriggers: true and executes AFTER UPDATE trigger side effects', async () => {
    const engine = await createEngine((db) => {
      db.run('CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance INTEGER);');
      db.run('CREATE TABLE audit (changes INTEGER);');
      db.run("INSERT INTO accounts VALUES (1, 100);");
      db.run('INSERT INTO audit VALUES (0);');
      db.run(
        'CREATE TRIGGER tr_audit AFTER UPDATE ON accounts BEGIN UPDATE audit SET changes = changes + 1; END;',
      );
    });
    engine.setEditMode(true);

    const upd = engine.updateCell({
      table: 'accounts',
      column: 'balance',
      value: 250,
      isWithoutRowid: false,
      rowid: 1,
    });
    expect(upd.hasTriggers).toBe(true);
    expect(upd.rowsModified).toBe(1);
    expect(upd.totalChangesDelta).toBe(2);

    const auditRows = engine.runSql('SELECT changes FROM audit;');
    expect(auditRows.rows).toEqual([[1]]);
    expect(auditRows.rowsModified).toBe(0);
    expect(auditRows.hasTriggers).toBe(true);
  });

  it('caps runSql results at maxRows and sets truncated: true on a 1,200-row table', async () => {
    const engine = await createEngine((db) => {
      db.run('CREATE TABLE big (n INTEGER PRIMARY KEY);');
      db.run('BEGIN;');
      for (let i = 1; i <= 1200; i++) {
        db.run('INSERT INTO big VALUES (?);', [i]);
      }
      db.run('COMMIT;');
    });

    const res = engine.runSql('SELECT n FROM big ORDER BY n;', 500);
    expect(res.columns).toEqual(['n']);
    expect(res.rows).toHaveLength(500);
    expect(res.totalRowsReturned).toBe(500);
    expect(res.truncated).toBe(true);
    expect(res.rows[0]).toEqual([1]);
    expect(res.rows[499]).toEqual([500]);

    const browseRes = engine.browse('big', { limit: 9999 });
    expect(browseRes.limit).toBe(500);
    expect(browseRes.rows).toHaveLength(500);
    expect(browseRes.totalRows).toBe(1200);
    expect(browseRes.truncated).toBe(true);

    const filtered = engine.browse('big', { filter: '1199' });
    expect(filtered.totalRows).toBe(1);
    expect(filtered.rows).toEqual([[1199, 1199]]);
  });

  it('returns real SQLite metadata in getOverview()', async () => {
    const engine = await createEngine((db) => {
      db.run('PRAGMA user_version = 42;');
      db.run('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);');
      db.run('CREATE INDEX idx_users_email ON users(email);');
      db.run('CREATE VIEW v_users AS SELECT id FROM users;');
      db.run("INSERT INTO users VALUES (1, 'a@example.com');");
    });

    const ov = engine.getOverview();
    expect(ov.sqliteVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(ov.userVersion).toBe(42);
    expect(ov.encoding).toMatch(/UTF-8/i);
    expect(ov.pageSize).toBeGreaterThanOrEqual(512);
    expect(ov.pageCount).toBeGreaterThanOrEqual(1);
    expect(typeof ov.foreignKeysEnabled).toBe('boolean');
    expect(ov.tableCount).toBe(1);
    expect(ov.viewCount).toBe(1);
    expect(ov.indexCount).toBe(1);
    expect(ov.triggerCount).toBe(0);
    expect(ov.hasTriggers).toBe(false);
    expect(ov.tables).toEqual([
      { name: 'users', type: 'table', rowCount: 1, isWithoutRowid: false },
      { name: 'v_users', type: 'view', rowCount: 1, isWithoutRowid: false },
    ]);
  });

  it('passes integrity check on healthy DB and detects foreign key violations', async () => {
    const healthy = await createEngine((db) => {
      db.run('PRAGMA foreign_keys = ON;');
      db.run('CREATE TABLE parents (id INTEGER PRIMARY KEY);');
      db.run('CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parents(id));');
      db.run('INSERT INTO parents VALUES (1);');
      db.run('INSERT INTO children VALUES (10, 1);');
    });

    const okRes = healthy.runIntegrityCheck();
    expect(okRes.ok).toBe(true);
    expect(okRes.integrityMessages).toEqual(['ok']);
    expect(okRes.foreignKeyViolations).toEqual([]);

    const broken = await createEngine((db) => {
      db.run('PRAGMA foreign_keys = OFF;');
      db.run('CREATE TABLE parents (id INTEGER PRIMARY KEY);');
      db.run('CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parents(id));');
      db.run('INSERT INTO children VALUES (10, 999);');
    });

    const failRes = broken.runIntegrityCheck();
    expect(failRes.ok).toBe(false);
    expect(failRes.integrityMessages).toEqual(['ok']);
    expect(failRes.foreignKeyViolations).toEqual([
      { table: 'children', rowid: 10, parent: 'parents', fkid: 0 },
    ]);
  });

  it('supports alterStructure DDL inside transactions and exports persisted bytes', async () => {
    const engine = await createEngine((db) => {
      db.run('CREATE TABLE existing (id INTEGER PRIMARY KEY);');
    });
    engine.setEditMode(true);

    engine.alterStructure({
      action: 'createTable',
      table: 'projects',
      columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true, autoIncrement: true },
        { name: 'title', type: 'TEXT', notNull: true },
        { name: 'obsolete', type: 'TEXT', defaultValue: "''" },
      ],
    });
    engine.alterStructure({
      action: 'addColumn',
      table: 'projects',
      column: { name: 'status', type: 'TEXT', defaultValue: "'open'" },
    });
    engine.alterStructure({
      action: 'dropColumn',
      table: 'projects',
      column: 'obsolete',
    });
    engine.alterStructure({
      action: 'createIndex',
      indexName: 'idx_projects_title',
      table: 'projects',
      columns: ['title'],
    });

    const struct = engine.getStructure('projects');
    expect(struct.columns.map((c) => c.name)).toEqual(['id', 'title', 'status']);
    expect(struct.indexes.some((i) => i.name === 'idx_projects_title')).toBe(true);

    engine.alterStructure({ action: 'dropIndex', indexName: 'idx_projects_title' });
    engine.alterStructure({ action: 'dropTable', table: 'existing' });
    expect(engine.getOverview().tables.map((t) => t.name)).toEqual(['projects']);

    const exported = engine.exportBytes();
    const reopened = new SqliteEngine();
    engines.push(reopened);
    await reopened.open(exported, WASM_PATH);
    expect(reopened.getOverview().tables.map((t) => t.name)).toEqual(['projects']);
  });
});
