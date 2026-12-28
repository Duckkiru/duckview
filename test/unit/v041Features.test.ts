// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseSqlDump } from '../../src/adapters/sqlDumpParser';
import { deleteHotExitBackup, readHotExitBackup, writeHotExitBackup } from '../../src/core/hotExitStore';
import { SqliteEngine } from '../../src/workers/sqliteWorker';
import { buildErdEdgePath, computeErdLayout, type ErdGraph } from '../../src/webview/viewers/erdLayout';

const WASM_PATH = join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');

describe('ERD Auto-Layout (65+ tables, self-ref, composite PK, isolated)', () => {
  it('lays out 65 tables with zero overlapping bounding boxes and handles self-reference loops', () => {
    const tables: ErdGraph['tables'] = [];
    const edges: ErdGraph['edges'] = [];

    // Hub table (provinces) + 15 child tables + chain tables + self-ref + isolated
    tables.push({
      name: 'provinces',
      type: 'table',
      rowCount: 34,
      isWithoutRowid: false,
      columns: [
        { name: 'id', type: 'INTEGER', isPk: true, isFk: false, notNull: true },
        { name: 'code', type: 'TEXT', isPk: false, isFk: false, notNull: true },
        { name: 'name', type: 'TEXT', isPk: false, isFk: false, notNull: true },
      ],
    });

    for (let i = 1; i <= 15; i++) {
      const tName = `province_meta_${i}`;
      tables.push({
        name: tName,
        type: 'table',
        rowCount: i * 10,
        isWithoutRowid: false,
        columns: [
          { name: 'id', type: 'INTEGER', isPk: true, isFk: false, notNull: true },
          { name: 'province_id', type: 'INTEGER', isPk: false, isFk: true, notNull: true },
          { name: 'label', type: 'TEXT', isPk: false, isFk: false, notNull: false },
        ],
      });
      edges.push({
        id: `e_${i}`,
        fromTable: tName,
        fromColumn: 'province_id',
        toTable: 'provinces',
        toColumn: 'id',
        isSelfRef: false,
      });
    }

    // Self-referencing tree table
    tables.push({
      name: 'categories',
      type: 'table',
      rowCount: 42,
      isWithoutRowid: false,
      columns: [
        { name: 'id', type: 'INTEGER', isPk: true, isFk: false, notNull: true },
        { name: 'parent_id', type: 'INTEGER', isPk: false, isFk: true, notNull: false },
      ],
    });
    edges.push({
      id: 'e_self',
      fromTable: 'categories',
      fromColumn: 'parent_id',
      toTable: 'categories',
      toColumn: 'id',
      isSelfRef: true,
    });

    // Remaining isolated tables (no PK on some) to reach 65 total
    for (let i = tables.length; i < 65; i++) {
      tables.push({
        name: `standalone_${i}`,
        type: i % 9 === 0 ? 'view' : 'table',
        rowCount: -1,
        isWithoutRowid: false,
        columns: [
          { name: 'col_a', type: 'TEXT', isPk: i % 2 === 0, isFk: false, notNull: false },
          { name: 'col_b', type: 'INTEGER', isPk: i % 4 === 0, isFk: false, notNull: false },
        ],
      });
    }

    const start = performance.now();
    const layout = computeErdLayout({ tables, edges });
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(250);
    expect(layout.nodes).toHaveLength(65);
    expect(layout.width).toBeGreaterThan(640);
    expect(layout.height).toBeGreaterThan(360);

    // Assert zero overlapping bounding boxes
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        const a = layout.nodes[i];
        const b = layout.nodes[j];
        const overlaps =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlaps, `Overlap between ${a.name} and ${b.name}`).toBe(false);
      }
    }

    const cat = layout.nodes.find((n) => n.name === 'categories')!;
    const selfPath = buildErdEdgePath(cat, cat, 1, 0, true);
    expect(selfPath.startsWith('M ')).toBe(true);
    expect(selfPath).toContain('C ');
  });
});

describe('SqliteEngine.getErd()', () => {
  it('extracts tables, views, PKs, FKs, self-references, and row counts in one call', async () => {
    const engine = new SqliteEngine();
    await engine.open(new Uint8Array(0), WASM_PATH);
    engine.setEditMode(true);
    engine.runSql(`
      CREATE TABLE provinces (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE wards (
        id INTEGER PRIMARY KEY,
        province_id INTEGER NOT NULL REFERENCES provinces(id) ON DELETE CASCADE,
        name TEXT NOT NULL
      );
      CREATE TABLE categories (
        id INTEGER PRIMARY KEY,
        parent_id INTEGER REFERENCES categories(id)
      );
      CREATE TABLE kv (ns TEXT NOT NULL, k TEXT NOT NULL, v TEXT, PRIMARY KEY (ns, k)) WITHOUT ROWID;
      CREATE VIEW v_wards AS SELECT id, name FROM wards;
      INSERT INTO provinces VALUES (1, 'Bắc Ninh');
      INSERT INTO wards VALUES (10, 1, 'Phường Kinh Bắc');
    `);

    const erd = engine.getErd();
    engine.close();

    expect(erd.tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['provinces', 'wards', 'categories', 'kv', 'v_wards']),
    );
    expect(erd.edges.find((e) => e.fromTable === 'wards' && e.toTable === 'provinces')).toMatchObject({
      fromColumn: 'province_id',
      toColumn: 'id',
      onDelete: 'CASCADE',
      isSelfRef: false,
    });
    expect(erd.edges.find((e) => e.fromTable === 'categories' && e.toTable === 'categories')?.isSelfRef).toBe(true);
    expect(erd.tables.find((t) => t.name === 'wards')?.rowCount).toBe(1);
    expect(erd.tables.find((t) => t.name === 'kv')?.isWithoutRowid).toBe(true);
    expect(erd.tables.find((t) => t.name === 'v_wards')?.type).toBe('view');
  });
});

describe('PostgreSQL pg_dump parser', () => {
  it('parses pg_dump with SERIAL, ALTER TABLE ONLY constraints, COPY FROM stdin, $$ triggers & USING btree index', () => {
    const pgDump = `--
-- PostgreSQL database dump
-- Dumped from database version 16.4
-- Dumped by pg_dump version 16.4
--
SET statement_timeout = 0;
SET client_encoding = 'UTF8';

CREATE TABLE public.users (
  id BIGSERIAL NOT NULL,
  email character varying(255) NOT NULL,
  bio text
);

CREATE TABLE public.orders (
  id SERIAL NOT NULL,
  user_id bigint NOT NULL,
  total numeric(12,2) NOT NULL
);

ALTER TABLE ONLY public.users
  ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.orders
  ADD CONSTRAINT orders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.orders
  ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX idx_users_email ON public.users USING btree (email);

CREATE FUNCTION public.touch_updated() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RETURN NEW;
END;
$$;

CREATE TRIGGER tr_users_bu BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.touch_updated();

COPY public.users (id, email, bio) FROM stdin;
1	duck@example.com	Xin chào\\nViệt Nam
2	anon@example.com	\\N
\\.
`;

    const payload = parseSqlDump(pgDump, 'prod_backup.sql');
    expect(payload.dialect).toBe('postgresql');
    expect(payload.serverVersion).toBe('PostgreSQL 16.4');
    expect(payload.dumpToolVersion).toBe('pg_dump 16.4');
    expect(payload.charset).toBe('UTF8');
    expect(payload.tables).toHaveLength(2);

    const users = payload.tables.find((t) => t.name === 'users')!;
    expect(users.primaryKey).toEqual(['id']);
    expect(users.columns.find((c) => c.name === 'id')?.autoIncrement).toBe(true);
    expect(users.sampleRows).toEqual([
      ['1', 'duck@example.com', 'Xin chào\nViệt Nam'],
      ['2', 'anon@example.com', null],
    ]);

    const orders = payload.tables.find((t) => t.name === 'orders')!;
    expect(orders.primaryKey).toEqual(['id']);
    expect(orders.foreignKeys).toEqual([
      {
        name: 'orders_user_fk',
        columns: ['user_id'],
        refTable: 'users',
        refColumns: ['id'],
        onDelete: 'CASCADE',
        onUpdate: undefined,
      },
    ]);

    expect(payload.indexes).toHaveLength(1);
    expect(payload.indexes[0]).toMatchObject({
      name: 'idx_users_email',
      tableName: 'users',
      columns: ['email'],
      unique: true,
    });
    expect(payload.triggers).toHaveLength(1);
    expect(payload.triggers[0].name).toBe('tr_users_bu');
    expect(payload.warnings).toHaveLength(0);
  });
});

describe('Hot Exit backup store', () => {
  it('writes, reads, and cleans up Hot Exit backups safely', async () => {
    const backupPath = join(tmpdir(), `duckview-hotexit-${randomUUID()}.bakjson`);
    const sampleBytes = new Uint8Array([1, 2, 3, 4, 5]);

    await writeHotExitBackup(backupPath, {
      viewerKind: 'sqlite',
      originalUri: 'file:///tmp/demo.sqlite',
      bytesBase64: Buffer.from(sampleBytes).toString('base64'),
    });

    const restored = await readHotExitBackup(backupPath);
    expect(restored?.viewerKind).toBe('sqlite');
    expect(Array.from(Buffer.from(restored!.bytesBase64!, 'base64'))).toEqual([1, 2, 3, 4, 5]);

    await deleteHotExitBackup(backupPath);
    expect(await readHotExitBackup(backupPath)).toBeNull();

    // Corrupt backup returns null safely
    await fs.writeFile(backupPath, '{broken json', 'utf8');
    expect(await readHotExitBackup(backupPath)).toBeNull();
    await deleteHotExitBackup(backupPath);
  });
});
