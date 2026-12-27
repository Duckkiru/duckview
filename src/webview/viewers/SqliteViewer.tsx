// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState } from 'react';
import type { SqlitePayload } from '../../core/protocol';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: SqlitePayload;
  canEdit: boolean;
}

interface SqlResultTable {
  columns: string[];
  values: unknown[][];
}

interface SqlJsDatabase {
  run(sql: string, params?: unknown[]): void;
  exec(sql: string): SqlResultTable[];
  export(): Uint8Array;
  close(): void;
}

const FORBIDDEN_RO_SQL = /\b(?:ATTACH|DETACH|LOAD_EXTENSION)\b/i;

export default function SqliteViewer({ payload, canEdit }: Props) {
  const dbRef = useRef<SqlJsDatabase | null>(null);
  const [tables, setTables] = useState<string[]>([]);
  const [activeTable, setActiveTable] = useState<string | null>(null);
  const [sqlInput, setSqlInput] = useState('');
  const [result, setResult] = useState<SqlResultTable | null>(null);
  const [editUnlocked, setEditUnlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshTables = (db: SqlJsDatabase) => {
    const res = db.exec(
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name;",
    );
    const list = (res[0]?.values ?? []).map((r) => String(r[0]));
    setTables(list);
    return list;
  };

  useEffect(() => {
    let cancelled = false;

    const closeDb = () => {
      const db = dbRef.current;
      dbRef.current = null;
      if (db) {
        try {
          db.close();
        } catch {
          // Ignore double close
        }
      }
    };

    const unsub = onHostMessage((msg) => {
      if (msg.type === 'dispose') closeDb();
    });

    if (payload.overWasmCap || !payload.dbBase64) {
      return () => {
        unsub();
        closeDb();
      };
    }

    (async () => {
      try {
        const initSqlJsModule = await import('sql.js');
        const initSqlJs = initSqlJsModule.default ?? (initSqlJsModule as unknown as (o: unknown) => Promise<unknown>);
        const wasmMeta = document.querySelector('meta[name="ufv-sql-wasm"]')?.getAttribute('content');

        const SQL = (await initSqlJs({
          locateFile: () => wasmMeta || './sql-wasm.wasm',
        })) as { Database: new (bytes: Uint8Array) => SqlJsDatabase };

        if (cancelled) return;
        const bin = atob(payload.dbBase64!);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

        const db = new SQL.Database(bytes);
        // Engine-level read-only hardening (never rely on keyword regex alone)
        db.run('PRAGMA query_only = ON;');
        db.run('PRAGMA trusted_schema = OFF;');
        dbRef.current = db;

        const list = refreshTables(db);
        if (list.length > 0) {
          const first = list[0];
          setActiveTable(first);
          const q = `SELECT rowid, * FROM "${first.replace(/"/g, '""')}" LIMIT 200;`;
          setSqlInput(q);
          const r = db.exec(q);
          setResult(r[0] ?? { columns: [], values: [] });
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      unsub();
      closeDb();
    };
  }, [payload]);

  const syncDbToHost = (db: SqlJsDatabase) => {
    const exported = db.export();
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < exported.length; i += chunk) {
      binary += String.fromCharCode(...exported.subarray(i, i + chunk));
    }
    getVsCodeApi().postMessage({ type: 'updateSqliteBytes', dbBase64: btoa(binary) });
  };

  const runSql = (queryText: string) => {
    const db = dbRef.current;
    if (!db) return;
    setError(null);
    if (FORBIDDEN_RO_SQL.test(queryText)) {
      setError('Blocked ATTACH / DETACH / LOAD_EXTENSION statements for security.');
      return;
    }
    try {
      const res = db.exec(queryText);
      if (editUnlocked) {
        refreshTables(db);
        syncDbToHost(db);
      }
      if (res.length > 0) {
        setResult(res[res.length - 1]);
      } else if (activeTable) {
        const reload = db.exec(`SELECT rowid, * FROM "${activeTable.replace(/"/g, '""')}" LIMIT 200;`);
        setResult(reload[0] ?? { columns: [], values: [] });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const openTable = (tableName: string) => {
    setActiveTable(tableName);
    const q = `SELECT rowid, * FROM "${tableName.replace(/"/g, '""')}" LIMIT 200;`;
    setSqlInput(q);
    runSql(q);
  };

  const toggleEditMode = () => {
    const db = dbRef.current;
    if (!db || !canEdit) return;
    if (!editUnlocked) {
      if (!window.confirm('Unlock SQLite Edit Mode? Writes modify in-memory DB until you press Save (Ctrl+S).')) {
        return;
      }
      db.run('PRAGMA query_only = OFF;');
      setEditUnlocked(true);
    } else {
      db.run('PRAGMA query_only = ON;');
      setEditUnlocked(false);
    }
  };

  const deleteRowByRowId = (rowId: unknown) => {
    if (!editUnlocked || !activeTable || rowId === undefined || rowId === null) return;
    const db = dbRef.current;
    if (!db) return;
    const safeTable = activeTable.replace(/"/g, '""');
    db.run(`DELETE FROM "${safeTable}" WHERE rowid = ?;`, [rowId]);
    syncDbToHost(db);
    openTable(activeTable);
  };

  if (payload.overWasmCap) {
    return (
      <div className="ufv-center-state">
        <div className="ufv-error-box">
          <strong>Database exceeds 500 MB WASM cap</strong>
          <p>{payload.headerSummary}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="ufv-sql-grid">
      <aside className="ufv-pres-sidebar">
        <p className="ufv-badge">{payload.headerSummary}</p>
        {canEdit && (
          <button
            className={`ufv-btn ${editUnlocked ? 'ufv-btn-danger' : ''}`}
            onClick={toggleEditMode}
          >
            {editUnlocked ? '🔓 Edit Mode ON (Lock)' : '🔒 Read-Only (Unlock Edit)'}
          </button>
        )}
        <h4>Tables & Views ({tables.length})</h4>
        {tables.map((t) => (
          <button
            key={t}
            className={`ufv-entry-btn ${activeTable === t ? 'ufv-btn-active' : ''}`}
            onClick={() => openTable(t)}
          >
            {t}
          </button>
        ))}
      </aside>

      <main className="ufv-sql-main">
        <textarea
          className="ufv-sql-editor"
          value={sqlInput}
          onChange={(e) => setSqlInput(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              runSql(sqlInput);
            }
          }}
          placeholder={editUnlocked ? 'Run SQL (Ctrl+Enter)…' : 'Run read-only SQL (PRAGMA query_only = ON · Ctrl+Enter)…'}
        />
        <div className="ufv-sheet-bar">
          <button className="ufv-btn ufv-btn-primary" onClick={() => runSql(sqlInput)}>
            Run SQL (Ctrl+Enter)
          </button>
          <span className="ufv-meta-muted">
            {editUnlocked ? 'Edit Mode: Save (Ctrl+S) writes atomically' : 'Read-Only engine lock active'}
          </span>
        </div>

        {error && <div className="ufv-error-box">{error}</div>}

        <div className="ufv-table-wrap">
          {result && result.columns.length > 0 ? (
            <table className="ufv-table">
              <thead>
                <tr>
                  {editUnlocked && activeTable && result.columns[0] === 'rowid' && <th>Action</th>}
                  {result.columns.map((col, idx) => (
                    <th key={idx}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.values.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {editUnlocked && activeTable && result.columns[0] === 'rowid' && (
                      <td>
                        <button
                          className="ufv-btn ufv-btn-danger"
                          onClick={() => deleteRowByRowId(row[0])}
                        >
                          Del
                        </button>
                      </td>
                    )}
                    {row.map((val, cIdx) => (
                      <td key={cIdx}>{val === null || val === undefined ? 'NULL' : String(val)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No rows returned.</p>
          )}
        </div>
      </main>
    </div>
  );
}
