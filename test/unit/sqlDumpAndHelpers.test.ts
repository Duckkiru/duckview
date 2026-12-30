// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { describe, expect, it } from 'vitest';
import { parseSqlDump } from '../../src/adapters/sqlDumpParser';
import { applySqlDumpMutation } from '../../src/core/sqlDumpMutations';
import {
  buildRowWhereClause,
  buildSafeDbTableMarkdown,
  getViewWritableOps,
  isWithoutRowidTable,
  quoteSqlIdent,
  stripSqlCommentsAndStrings,
  validateClientCellValue,
} from '../../src/core/sqliteHelpers';

describe('sqliteHelpers', () => {
  it('strips comments, strings, and quoted identifiers accurately without breaking line breaks', () => {
    const sql = [
      "SELECT 'WITHOUT ROWID ''escaped'' \\'still\\'' AS a, \"col_name\" AS b -- WITHOUT ROWID",
      '# MySQL comment WITHOUT ROWID',
      '/* block comment',
      '   WITHOUT ROWID */',
      'FROM t;',
    ].join('\n');

    const stripped = stripSqlCommentsAndStrings(sql, { allowHashComments: true });
    expect(stripped).not.toMatch(/WITHOUT\s+ROWID/i);
    expect(stripped).not.toContain('col_name');
    expect(stripped.split('\n')).toHaveLength(sql.split('\n').length);

    const keepDouble = stripSqlCommentsAndStrings('SELECT "col_name", \'secret\' FROM t', {
      preserveDoubleQuoted: true,
    });
    expect(keepDouble).toContain('"col_name"');
    expect(keepDouble).not.toContain('secret');

    const keepHash = stripSqlCommentsAndStrings('SELECT 1 # WITHOUT ROWID', {
      allowHashComments: false,
    });
    expect(keepHash).toContain('# WITHOUT ROWID');
  });

  it('rejects WITHOUT ROWID keyword inside strings, comments, or quoted names', () => {
    expect(
      isWithoutRowidTable("CREATE TABLE t (note TEXT DEFAULT 'WITHOUT ROWID') /* WITHOUT ROWID */"),
    ).toBe(false);
    expect(
      isWithoutRowidTable('CREATE TABLE `without rowid` (id INT PRIMARY KEY) -- WITHOUT ROWID'),
    ).toBe(false);
    expect(
      isWithoutRowidTable('CREATE TABLE "WITHOUT ROWID" (id INT PRIMARY KEY)'),
    ).toBe(false);
    expect(
      isWithoutRowidTable("CREATE TABLE t (k TEXT PRIMARY KEY, v TEXT DEFAULT 'foo)') WITHOUT ROWID"),
    ).toBe(true);
    expect(
      isWithoutRowidTable('CREATE TABLE t (k TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;'),
    ).toBe(true);
    expect(isWithoutRowidTable(null)).toBe(false);
  });

  it('quotes SQL identifiers safely by doubling embedded double quotes', () => {
    expect(quoteSqlIdent('users')).toBe('"users"');
    expect(quoteSqlIdent('a"b"c')).toBe('"a""b""c"');
  });

  it('builds rowid = ? for regular tables and IS ? for WITHOUT ROWID composite PKs including NULL', () => {
    const regular = buildRowWhereClause({
      isWithoutRowid: false,
      pkColumns: ['id'],
      rowid: 42,
      pkValues: { id: 1 },
    });
    expect(regular).toEqual({ clause: 'rowid = ?', params: [42] });

    const withoutRowid = buildRowWhereClause({
      isWithoutRowid: true,
      pkColumns: ['tenant_id', 'code'],
      pkValues: { tenant_id: 'vn', code: null },
    });
    expect(withoutRowid).toEqual({
      clause: '"tenant_id" IS ? AND "code" IS ?',
      params: ['vn', null],
    });

    expect(() =>
      buildRowWhereClause({
        isWithoutRowid: false,
        pkColumns: ['id'],
        pkValues: { id: 1 },
      }),
    ).toThrow(/rowid/i);

    expect(() =>
      buildRowWhereClause({
        isWithoutRowid: true,
        pkColumns: [],
        pkValues: {},
      }),
    ).toThrow(/PRIMARY KEY/i);
  });

  it('detects INSTEAD OF writable operations on SQLite views while ignoring comments/strings', () => {
    const regularOps = getViewWritableOps('v_users', [
      {
        tbl_name: 'other_view',
        sql: 'CREATE TRIGGER tr_other INSTEAD OF DELETE ON other_view BEGIN SELECT 1; END',
      },
      {
        tbl_name: 'v_users',
        sql: "CREATE TRIGGER tr_note AFTER INSERT ON v_users BEGIN SELECT 'INSTEAD OF UPDATE'; END -- INSTEAD OF DELETE",
      },
    ]);
    expect(regularOps).toEqual({ canInsert: false, canUpdate: false, canDelete: false });

    const writableOps = getViewWritableOps('V_Users', [
      {
        tbl_name: 'v_users',
        sql: 'CREATE TRIGGER "instead of insert" INSTEAD OF UPDATE ON v_users BEGIN UPDATE users SET name = NEW.name WHERE id = OLD.id; END',
      },
    ]);
    expect(writableOps).toEqual({ canInsert: false, canUpdate: true, canDelete: false });
  });

  it('validates client cell values with Vietnamese errors', () => {
    expect(
      validateClientCellValue('', {
        name: 'email',
        type: 'TEXT',
        notNull: true,
        hasDefault: false,
        isNullChecked: true,
      }),
    ).toMatch(/NOT NULL/);

    expect(
      validateClientCellValue('', {
        name: 'bio',
        type: 'TEXT',
        notNull: false,
        hasDefault: false,
        isNullChecked: true,
      }),
    ).toBeNull();

    expect(
      validateClientCellValue('', {
        name: 'status',
        type: 'TEXT',
        notNull: true,
        hasDefault: true,
        isNullChecked: true,
      }),
    ).toBeNull();

    expect(
      validateClientCellValue('42', { name: 'age', type: 'INTEGER', notNull: true, hasDefault: false }),
    ).toBeNull();
    expect(
      validateClientCellValue('42.5', { name: 'age', type: 'INTEGER', notNull: true, hasDefault: false }),
    ).toMatch(/số nguyên/);
    expect(
      validateClientCellValue('99999999999999999999999', {
        name: 'big',
        type: 'BIGINT',
        notNull: false,
        hasDefault: false,
      }),
    ).toMatch(/64-bit/);

    expect(
      validateClientCellValue('3.14', { name: 'rate', type: 'REAL', notNull: false, hasDefault: false }),
    ).toBeNull();
    expect(
      validateClientCellValue('1.5e-2', { name: 'price', type: 'DECIMAL(10,2)', notNull: false, hasDefault: false }),
    ).toBeNull();
    expect(
      validateClientCellValue('NaN', { name: 'rate', type: 'FLOAT', notNull: false, hasDefault: false }),
    ).toMatch(/số thực/);
    expect(
      validateClientCellValue('', { name: 'note', type: 'TEXT', notNull: true, hasDefault: false }),
    ).toBeNull();
  });

  it('wraps DB table markdown exports in Untrusted Data Fence and escapes delimiters', () => {
    const exported = buildSafeDbTableMarkdown({
      fileName: 'app.sqlite',
      tableName: 'notes | <script>',
      columns: ['id', 'body'],
      rows: [
        [1, 'a | b ```UNTRUSTED_FILE_DATA <img src=x>\nline2'],
        [2, null],
        [3, new Uint8Array([1, 2, 3])],
      ],
      sha256Short: 'deadbeef',
    });

    expect(exported.markdown).toContain(`<<<BEGIN_UNTRUSTED_FILE_DATA_${exported.fenceId}>>>`);
    expect(exported.markdown).toContain(`<<<END_UNTRUSTED_FILE_DATA_${exported.fenceId}>>>`);
    expect(exported.markdown).toContain('sha256:deadbeef');
    expect(exported.markdown).toContain('a \\| b');
    expect(exported.markdown).toContain('UNTRUSTED\\_FILE\\_DATA');
    expect(exported.markdown).toContain('&lt;img src=x&gt;');
    expect(exported.markdown).toContain('[BLOB 3 bytes]');
    expect(exported.markdown).toContain('| 2 | NULL |');
  });
});

describe('sqlDumpParser', () => {
  it('parses a phpMyAdmin/MariaDB dump with provinces & wards, composite PK, ALTER TABLE FK, and Vietnamese UTF-8 inserts', () => {
    const dump = `-- phpMyAdmin SQL Dump
-- version 5.2.1
-- https://www.phpmyadmin.net/
-- Host: 127.0.0.1
-- Server version: 10.4.32-MariaDB
-- Database: \`vn_admin\`

SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO";
/*!40101 SET NAMES utf8mb4 */;

CREATE TABLE \`provinces\` (
  \`code\` varchar(20) NOT NULL COMMENT 'Mã tỉnh/thành',
  \`name\` varchar(255) NOT NULL,
  \`full_name\` varchar(255) DEFAULT 'Chưa xác định',
  \`note\` text DEFAULT 'NOT NULL AUTO_INCREMENT'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO \`provinces\` (\`code\`, \`name\`, \`full_name\`, \`note\`) VALUES
('01', 'Hà Nội', 'Thành phố Hà Nội, Thủ đô', 'Cô ''Mai'' & \\'Anh\\''),
('79', 'Hồ Chí Minh', 'Thành phố Hồ Chí Minh', NULL);

CREATE TABLE \`wards\` (
  \`province_code\` varchar(20) NOT NULL,
  \`code\` varchar(20) NOT NULL,
  \`name\` varchar(255) NOT NULL,
  \`sort_order\` int(11) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO \`wards\` (\`province_code\`, \`code\`, \`name\`, \`sort_order\`) VALUES
('01', '00001', 'Phường Phúc Xá, Ba Đình', 1),
('79', '26734', 'Phường Bến Nghé', 2);

ALTER TABLE \`provinces\`
  ADD PRIMARY KEY (\`code\`),
  ADD UNIQUE KEY \`uq_provinces_name\` (\`name\`);

ALTER TABLE \`wards\`
  ADD PRIMARY KEY (\`province_code\`, \`code\`),
  ADD KEY \`idx_wards_name\` (\`name\`),
  ADD CONSTRAINT \`fk_wards_province\` FOREIGN KEY (\`province_code\`) REFERENCES \`provinces\` (\`code\`) ON DELETE CASCADE ON UPDATE RESTRICT;

DELIMITER $$
CREATE TRIGGER \`tr_wards_ai\` AFTER INSERT ON \`wards\` FOR EACH ROW BEGIN
  UPDATE \`provinces\` SET \`name\` = \`name\` WHERE \`code\` = NEW.\`province_code\`;
END $$
DELIMITER ;
`;

    const payload = parseSqlDump(new TextEncoder().encode(dump), 'vn_admin.sql', 'abc123');
    expect(payload.kind).toBe('sqlDump');
    expect(payload.dialect).toBe('mysql-mariadb');
    expect(payload.dialectNote).toMatch(/MySQL/i);
    expect(payload.serverVersion).toBe('MariaDB 10.4.32');
    expect(payload.dumpToolVersion).toBe('phpMyAdmin SQL Dump 5.2.1');
    expect(payload.databaseName).toBe('vn_admin');
    expect(payload.charset).toBe('utf8mb4');
    expect(payload.tables).toHaveLength(2);

    const provinces = payload.tables.find((t) => t.name === 'provinces')!;
    expect(provinces.engine).toBe('InnoDB');
    expect(provinces.charset).toBe('utf8mb4');
    expect(provinces.primaryKey).toEqual(['code']);
    const noteCol = provinces.columns.find((c) => c.name === 'note')!;
    expect(noteCol.notNull).toBe(false);
    expect(noteCol.autoIncrement).toBe(false);
    expect(provinces.columns.find((c) => c.name === 'code')?.comment).toBe('Mã tỉnh/thành');
    expect(provinces.columns.find((c) => c.name === 'full_name')?.defaultValue).toBe("'Chưa xác định'");
    expect(provinces.columns.find((c) => c.name === 'name')?.unique).toBe(true);
    expect(provinces.sampleRows).toEqual([
      ['01', 'Hà Nội', 'Thành phố Hà Nội, Thủ đô', "Cô 'Mai' & 'Anh'"],
      ['79', 'Hồ Chí Minh', 'Thành phố Hồ Chí Minh', null],
    ]);

    const wards = payload.tables.find((t) => t.name === 'wards')!;
    expect(wards.primaryKey).toEqual(['province_code', 'code']);
    expect(wards.foreignKeys).toEqual([
      {
        name: 'fk_wards_province',
        columns: ['province_code'],
        refTable: 'provinces',
        refColumns: ['code'],
        onDelete: 'CASCADE',
        onUpdate: 'RESTRICT',
      },
    ]);
    expect(wards.sampleRows).toEqual([
      ['01', '00001', 'Phường Phúc Xá, Ba Đình', 1],
      ['79', '26734', 'Phường Bến Nghé', 2],
    ]);

    expect(payload.indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining(['uq_provinces_name', 'idx_wards_name']),
    );
    expect(payload.triggers).toHaveLength(1);
    expect(payload.triggers[0].name).toBe('tr_wards_ai');
    expect(payload.triggers[0].tableName).toBe('wards');
    expect(payload.triggers[0].timing).toBe('AFTER');
    expect(payload.triggers[0].event).toBe('INSERT');
    expect(payload.markdownExport).toBeDefined();
    expect(payload.markdownExport!.markdown).toContain(`<<<BEGIN_UNTRUSTED_FILE_DATA_${payload.markdownExport!.fenceId}>>>`);
  });

  it('parses a SQLite dump with AUTOINCREMENT, WITHOUT ROWID, VIEW, INDEX, and TRIGGER', () => {
    const dump = `-- SQLite version 3.45.1
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  bio TEXT DEFAULT 'WITHOUT ROWID'
) /* WITHOUT ROWID */;

CREATE TABLE kv_store (
  ns TEXT NOT NULL,
  key TEXT NOT NULL,
  val TEXT,
  PRIMARY KEY (ns, key)
) WITHOUT ROWID;

CREATE INDEX idx_users_email ON users (email);

CREATE VIEW v_users AS SELECT id, email FROM users;

CREATE TRIGGER tr_v_users_update
INSTEAD OF UPDATE ON v_users
BEGIN
  UPDATE users SET email = NEW.email WHERE id = OLD.id;
END;

INSERT INTO users (id, email, bio) VALUES (1, 'duck@example.com', 'Xin chào');
COMMIT;
`;

    const payload = parseSqlDump(dump, 'sample.sql');
    expect(payload.dialect).toBe('sqlite');
    expect(payload.serverVersion).toBe('SQLite 3.45.1');
    expect(payload.tables).toHaveLength(2);

    const users = payload.tables.find((t) => t.name === 'users')!;
    expect(users.withoutRowid).toBe(false);
    expect(users.columns.find((c) => c.name === 'id')?.autoIncrement).toBe(true);
    expect(users.columns.find((c) => c.name === 'email')?.unique).toBe(true);
    expect(users.sampleRows).toEqual([[1, 'duck@example.com', 'Xin chào']]);

    const kv = payload.tables.find((t) => t.name === 'kv_store')!;
    expect(kv.withoutRowid).toBe(true);
    expect(kv.primaryKey).toEqual(['ns', 'key']);

    expect(payload.indexes).toHaveLength(1);
    expect(payload.indexes[0]).toMatchObject({
      name: 'idx_users_email',
      tableName: 'users',
      columns: ['email'],
      unique: false,
      source: 'create-index',
    });

    expect(payload.views).toHaveLength(1);
    expect(payload.views[0].name).toBe('v_users');

    expect(payload.triggers).toHaveLength(1);
    expect(payload.triggers[0]).toMatchObject({
      name: 'tr_v_users_update',
      tableName: 'v_users',
      timing: 'INSTEAD OF',
      event: 'UPDATE',
    });
  });

  it('caps sample INSERT rows at 200 per table and warns on PostgreSQL dumps without crashing', () => {
    const tuples = Array.from({ length: 260 }, (_, i) => `(${i + 1}, 'row-${i + 1}')`).join(',\n');
    const bigDump = `-- PostgreSQL database dump
-- Dumped from database version 16.1
CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL
);
INSERT INTO items (id, label) VALUES
${tuples};
`;

    const payload = parseSqlDump(bigDump, 'pg_dump.sql');
    expect(payload.tables).toHaveLength(1);
    expect(payload.tables[0].sampleRows).toHaveLength(200);
    expect(payload.tables[0].totalInsertedRowsSeen).toBe(260);
    expect(payload.tables[0].sampleTruncated).toBe(true);
    expect(payload.dialect).toBe('postgresql');
    expect(payload.serverVersion).toBe('PostgreSQL 16.1');
  });

  it('supports in-place SQL dump mutations (updateCell, insertRow, deleteRow, updateTableDdl, addColumn, createTable)', () => {
    const baseSql = `-- phpMyAdmin SQL Dump
CREATE TABLE \`provinces\` (
  \`id\` INT NOT NULL PRIMARY KEY,
  \`name\` VARCHAR(100) NOT NULL,
  \`note\` TEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO \`provinces\` (\`id\`, \`name\`, \`note\`) VALUES
(1, 'Đồng Nai', NULL),
(2, 'Hà Nội', 'Thủ đô');
`;

    // 1. Update cell (string with quote + numeric + NULL)
    let parsed = parseSqlDump(baseSql, 'test.sql');
    expect(parsed.rawSourceEditable).toBe(true);
    let res = applySqlDumpMutation(baseSql, parsed, {
      op: 'updateCell',
      tableName: 'provinces',
      rowIndex: 0,
      colIndex: 1,
      value: "TP Đồng Nai 'Mới'",
    });
    expect(res.error).toBeUndefined();
    let sql = res.nextSql;
    parsed = parseSqlDump(sql, 'test.sql');
    expect(parsed.tables[0].sampleRows[0][1]).toBe("TP Đồng Nai 'Mới'");

    // 2. Insert a new row
    res = applySqlDumpMutation(sql, parsed, {
      op: 'insertRow',
      tableName: 'provinces',
      values: { id: '3', name: 'Đà Nẵng', note: null },
    });
    expect(res.error).toBeUndefined();
    sql = res.nextSql;
    parsed = parseSqlDump(sql, 'test.sql');
    expect(parsed.tables[0].sampleRows).toHaveLength(3);
    expect(parsed.tables[0].sampleRows[2]).toEqual([3, 'Đà Nẵng', null]);

    // 3. Delete first tuple of a multi-row INSERT
    res = applySqlDumpMutation(sql, parsed, {
      op: 'deleteRow',
      tableName: 'provinces',
      rowIndex: 0,
    });
    expect(res.error).toBeUndefined();
    sql = res.nextSql;
    parsed = parseSqlDump(sql, 'test.sql');
    expect(parsed.tables[0].sampleRows).toHaveLength(2);
    expect(parsed.tables[0].sampleRows[0]).toEqual([2, 'Hà Nội', 'Thủ đô']);

    // 4. Delete single-row INSERT statement cleanly
    res = applySqlDumpMutation(sql, parsed, {
      op: 'deleteRow',
      tableName: 'provinces',
      rowIndex: 1,
    });
    expect(res.error).toBeUndefined();
    sql = res.nextSql;
    parsed = parseSqlDump(sql, 'test.sql');
    expect(parsed.tables[0].sampleRows).toHaveLength(1);

    // 5. Add Column via ALTER TABLE ADD COLUMN
    res = applySqlDumpMutation(sql, parsed, {
      op: 'addColumn',
      tableName: 'provinces',
      column: { name: 'region', type: 'VARCHAR(50)', notNull: true, defaultValue: 'South' },
    });
    expect(res.error).toBeUndefined();
    sql = res.nextSql;
    parsed = parseSqlDump(sql, 'test.sql');
    expect(parsed.tables[0].columns.map((c) => c.name)).toContain('region');

    // 6. Update Table DDL directly
    res = applySqlDumpMutation(sql, parsed, {
      op: 'updateTableDdl',
      tableName: 'provinces',
      ddl: 'CREATE TABLE `provinces` (\n  `id` INT NOT NULL PRIMARY KEY,\n  `name` VARCHAR(200) NOT NULL,\n  `note` TEXT\n) ENGINE=InnoDB',
    });
    expect(res.error).toBeUndefined();
    sql = res.nextSql;
    parsed = parseSqlDump(sql, 'test.sql');
    expect(parsed.tables[0].columns.find((c) => c.name === 'name')?.type).toBe('VARCHAR(200)');

    // 7. Create a new table
    res = applySqlDumpMutation(sql, parsed, {
      op: 'createTable',
      tableName: 'districts',
      columns: [
        { name: 'id', type: 'INT', primaryKey: true, notNull: true },
        { name: 'title', type: 'VARCHAR(120)', notNull: true },
      ],
    });
    expect(res.error).toBeUndefined();
    sql = res.nextSql;
    parsed = parseSqlDump(sql, 'test.sql');
    expect(parsed.tables.map((t) => t.name)).toEqual(['provinces', 'districts']);
  });
});
