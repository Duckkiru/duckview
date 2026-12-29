// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import type {
  SqliteBrowseData,
  SqliteColumnDefDto,
  SqliteErdData,
  SqliteIntegrityData,
  SqliteOverviewInfo,
  SqlitePayload,
  SqliteSqlData,
  SqliteStructureInfo,
} from '../../core/protocol';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';
import ErdDesigner from './ErdDesigner';

interface Props {
  payload: SqlitePayload;
  canEdit: boolean;
}

type WorkbenchTab = 'overview' | 'structure' | 'browse' | 'erd' | 'sql';

interface NewColDraft {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  defaultValue: string;
}

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;
const SQLITE_TYPES = ['INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC'];
const ROWID_ALIAS = '_ufv_rowid';

function validateBrowserCell(
  raw: string,
  col: { name: string; type: string; notNull: boolean; defaultValue: string | null },
  isNull: boolean,
): string | null {
  const hasDefault = col.defaultValue !== null && col.defaultValue !== '';
  if (isNull) {
    if (col.notNull && !hasDefault) {
      return `Cột "${col.name}" không cho phép NULL (NOT NULL).`;
    }
    return null;
  }
  const upper = col.type.trim().toUpperCase();
  if (/\b(?:INT|INTEGER|TINYINT|SMALLINT|MEDIUMINT|BIGINT|INT2|INT8)\b/.test(upper)) {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (col.notNull && !hasDefault) return `Cột "${col.name}" bắt buộc nhập (NOT NULL).`;
      if (hasDefault) return null;
      return `Cột "${col.name}" kiểu INTEGER — hãy nhập số nguyên hoặc tích NULL.`;
    }
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return `Cột "${col.name}" phải là số nguyên (${col.type}).`;
    }
    try {
      const n = BigInt(trimmed);
      if (n < INT64_MIN || n > INT64_MAX) {
        return `Cột "${col.name}" vượt phạm vi số nguyên 64-bit.`;
      }
    } catch {
      return `Cột "${col.name}" không phải số nguyên hợp lệ.`;
    }
    return null;
  }
  if (/\b(?:REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL)\b/.test(upper)) {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (col.notNull && !hasDefault) return `Cột "${col.name}" bắt buộc nhập (NOT NULL).`;
      if (hasDefault) return null;
      return `Cột "${col.name}" kiểu số — hãy nhập số hoặc tích NULL.`;
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed) || !Number.isFinite(Number(trimmed))) {
      return `Cột "${col.name}" phải là số thực hợp lệ (${col.type}).`;
    }
  }
  return null;
}

function coerceSqlValue(raw: string, type: string, isNull: boolean): unknown {
  if (isNull) return null;
  const upper = type.trim().toUpperCase();
  if (/\b(?:INT|INTEGER|TINYINT|SMALLINT|MEDIUMINT|BIGINT|INT2|INT8)\b/.test(upper)) {
    const trimmed = raw.trim();
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : trimmed;
  }
  if (/\b(?:REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL)\b/.test(upper)) {
    return Number(raw.trim());
  }
  return raw;
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (val instanceof Uint8Array) return `[BLOB ${val.byteLength} B]`;
  if (typeof val === 'object') {
    const maybeBuf = val as { byteLength?: number };
    if (typeof maybeBuf.byteLength === 'number') return `[BLOB ${maybeBuf.byteLength} B]`;
    return JSON.stringify(val);
  }
  return String(val);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SqliteViewer({ payload, canEdit }: Props) {
  const [overview, setOverview] = useState<SqliteOverviewInfo | null>(payload.overview ?? null);
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('overview');
  const [activeTable, setActiveTable] = useState<string | null>(payload.overview?.tables[0]?.name ?? null);
  const [structure, setStructure] = useState<SqliteStructureInfo | null>(null);
  const [browseData, setBrowseData] = useState<SqliteBrowseData | null>(null);
  const [browseFilter, setBrowseFilter] = useState('');
  const [browseOffset, setBrowseOffset] = useState(0);
  const [sortCol, setSortCol] = useState<string | undefined>(undefined);
  const [sortAsc, setSortAsc] = useState(true);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());

  const [editingCell, setEditingCell] = useState<{ rowIdx: number; colIdx: number; val: string; isNull: boolean } | null>(null);
  const [showInsertModal, setShowInsertModal] = useState(false);
  const [insertDraft, setInsertDraft] = useState<Record<string, { raw: string; isNull: boolean; useDefault: boolean }>>({});

  const [showCreateTableModal, setShowCreateTableModal] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const [newTableWithoutRowid, setNewTableWithoutRowid] = useState(false);
  const [newCols, setNewCols] = useState<NewColDraft[]>([
    { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true, defaultValue: '' },
    { name: 'name', type: 'TEXT', notNull: false, primaryKey: false, autoIncrement: false, defaultValue: '' },
  ]);

  const [showAddColModal, setShowAddColModal] = useState(false);
  const [addColDraft, setAddColDraft] = useState<NewColDraft>({
    name: '',
    type: 'TEXT',
    notNull: false,
    primaryKey: false,
    autoIncrement: false,
    defaultValue: '',
  });

  const [sqlInput, setSqlInput] = useState('');
  const [sqlHistory, setSqlHistory] = useState<string[]>([]);
  const [sqlRunning, setSqlRunning] = useState(false);
  const [activeQueryId, setActiveQueryId] = useState<string | null>(null);
  const [sqlResult, setSqlResult] = useState<SqliteSqlData | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);

  const [integrity, setIntegrity] = useState<SqliteIntegrityData | null>(null);
  const [integrityError, setIntegrityError] = useState<string | null>(null);
  const [integrityLoading, setIntegrityLoading] = useState(false);

  const [erdData, setErdData] = useState<SqliteErdData | null>(null);
  const [erdError, setErdError] = useState<string | null>(null);
  const [erdLoading, setErdLoading] = useState(false);

  const [mutationBanner, setMutationBanner] = useState<{ kind: 'warn' | 'err' | 'ok'; text: string } | null>(null);
  const [triggerBanner, setTriggerBanner] = useState<string | null>(null);

  const requestTableData = (
    tableName: string,
    opts?: { offset?: number; filter?: string; sortCol?: string; sortAsc?: boolean },
  ) => {
    setSelectedRows(new Set());
    setEditingCell(null);
    getVsCodeApi().postMessage({ type: 'sqliteGetStructure', name: tableName });
    getVsCodeApi().postMessage({
      type: 'sqliteBrowse',
      table: tableName,
      offset: opts?.offset ?? 0,
      limit: 200,
      filter: opts?.filter ?? '',
      sortCol: opts?.sortCol,
      sortAsc: opts?.sortAsc,
    });
  };

  useEffect(() => {
    setOverview(payload.overview ?? null);
    const first = payload.overview?.tables[0]?.name ?? null;
    setActiveTable(first);
    if (first && !payload.overWasmCap) {
      setSqlInput(`SELECT * FROM "${first.replace(/"/g, '""')}" LIMIT 200;`);
      requestTableData(first, { offset: 0, filter: '' });
    }
  }, [payload]);

  useEffect(() => {
    const unsub = onHostMessage((msg) => {
      switch (msg.type) {
        case 'sqliteOverview':
          setOverview(msg.overview);
          break;
        case 'sqliteStructure':
          setStructure(msg.structure);
          break;
        case 'sqliteBrowseResult':
          setBrowseData(msg.data);
          setBrowseOffset(msg.data.offset);
          setSelectedRows(new Set());
          break;
        case 'sqliteSqlResult':
          setSqlRunning(false);
          setActiveQueryId(null);
          if (msg.data) {
            setSqlResult(msg.data);
            setSqlError(null);
          } else {
            setSqlError(msg.error ?? (msg.cancelled ? 'Đã hủy truy vấn.' : 'Lỗi SQL.'));
          }
          break;
        case 'sqliteMutationResult':
          if (msg.error) {
            setMutationBanner({ kind: 'err', text: msg.error });
          } else if (msg.warning) {
            setMutationBanner({ kind: 'warn', text: msg.warning });
          } else {
            setMutationBanner({
              kind: 'ok',
              text: `Đã thực hiện ${msg.op} (ảnh hưởng: ${Math.max(msg.rowsModified, msg.totalChangesDelta)}). Bấm Ctrl+S để lưu xuống file.`,
            });
            if (activeTable) {
              if (msg.op === 'dropTable' && activeTable) {
                setActiveTable(null);
                setStructure(null);
                setBrowseData(null);
                setActiveTab('overview');
              } else {
                requestTableData(activeTable, {
                  offset: browseOffset,
                  filter: browseFilter,
                  sortCol,
                  sortAsc,
                });
              }
            }
          }
          break;
        case 'sqliteIntegrityResult':
          setIntegrityLoading(false);
          if (msg.data) {
            setIntegrity(msg.data);
            setIntegrityError(null);
          } else {
            setIntegrityError(msg.error ?? 'Kiểm tra toàn vẹn thất bại.');
          }
          break;
        case 'sqliteErdResult':
          setErdLoading(false);
          if (msg.data) {
            setErdData(msg.data);
            setErdError(null);
          } else {
            setErdError(msg.error ?? 'Không tải được sơ đồ ERD.');
          }
          break;
        case 'sqliteTriggerInvalidated':
          setTriggerBanner(msg.message);
          break;
      }
    });
    return unsub;
  }, [activeTable, browseOffset, browseFilter, sortCol, sortAsc]);

  const currentWritableOps = useMemo(() => {
    if (!canEdit || !structure) {
      return { canInsert: false, canUpdate: false, canDelete: false };
    }
    return structure.writableOps;
  }, [canEdit, structure]);

  const visibleColumns = useMemo(() => {
    if (!browseData) return [];
    return browseData.columns
      .map((name, idx) => ({ name, idx }))
      .filter((c) => !(browseData.hasRowidColumn && c.name === ROWID_ALIAS));
  }, [browseData]);

  const colMetaMap = useMemo(() => {
    const m = new Map<string, SqliteStructureInfo['columns'][number]>();
    for (const c of structure?.columns ?? []) m.set(c.name, c);
    return m;
  }, [structure]);

  const fkColSet = useMemo(() => new Set((structure?.foreignKeys ?? []).map((f) => f.from)), [structure]);

  const selectTable = (name: string, switchToBrowse = false) => {
    setActiveTable(name);
    setBrowseFilter('');
    setBrowseOffset(0);
    setSortCol(undefined);
    setSortAsc(true);
    setSqlInput(`SELECT * FROM "${name.replace(/"/g, '""')}" LIMIT 200;`);
    requestTableData(name, { offset: 0, filter: '' });
    if (switchToBrowse) setActiveTab('browse');
  };

  const runBrowseRefresh = (offset = browseOffset, nextFilter = browseFilter, nextSortCol = sortCol, nextSortAsc = sortAsc) => {
    if (!activeTable) return;
    requestTableData(activeTable, { offset, filter: nextFilter, sortCol: nextSortCol, sortAsc: nextSortAsc });
  };

  const toggleSort = (colName: string) => {
    const nextAsc = sortCol === colName ? !sortAsc : true;
    setSortCol(colName);
    setSortAsc(nextAsc);
    runBrowseRefresh(0, browseFilter, colName, nextAsc);
  };

  const buildRowLocator = (row: unknown[]) => {
    if (!browseData) return null;
    if (!browseData.isWithoutRowid && browseData.objectType === 'table' && browseData.hasRowidColumn) {
      const rowidIdx = browseData.columns.indexOf(ROWID_ALIAS);
      if (rowidIdx === -1) return null;
      return { isWithoutRowid: false, rowid: row[rowidIdx] as number | string };
    }
    const pkWhere = browseData.pkColumns.map((pk) => {
      const idx = browseData.columns.indexOf(pk);
      return { col: pk, val: idx === -1 ? null : row[idx] };
    });
    return { isWithoutRowid: true, pkWhere };
  };

  const commitInlineEdit = () => {
    if (!editingCell || !browseData || !currentWritableOps.canUpdate) {
      setEditingCell(null);
      return;
    }
    const row = browseData.rows[editingCell.rowIdx];
    const colName = browseData.columns[editingCell.colIdx];
    const colMeta = colMetaMap.get(colName);
    if (!row || !colName || !colMeta) {
      setEditingCell(null);
      return;
    }
    const err = validateBrowserCell(editingCell.val, colMeta, editingCell.isNull);
    if (err) {
      setMutationBanner({ kind: 'err', text: err });
      return;
    }
    const loc = buildRowLocator(row);
    if (!loc) {
      setMutationBanner({ kind: 'err', text: 'Không xác định được khóa dòng (rowid/PK) để cập nhật.' });
      return;
    }
    getVsCodeApi().postMessage({
      type: 'sqliteUpdateCell',
      table: browseData.name,
      column: colName,
      value: coerceSqlValue(editingCell.val, colMeta.type, editingCell.isNull),
      isWithoutRowid: loc.isWithoutRowid,
      rowid: loc.rowid,
      pkWhere: loc.pkWhere,
    });
    setEditingCell(null);
  };

  const openInsertDialog = () => {
    if (!structure) return;
    const draft: Record<string, { raw: string; isNull: boolean; useDefault: boolean }> = {};
    for (const c of structure.columns) {
      const hasDefault = c.defaultValue !== null && c.defaultValue !== '';
      const autoPk = c.pk > 0 && /INTEGER/i.test(c.type) && !structure.isWithoutRowid;
      draft[c.name] = {
        raw: '',
        isNull: !c.notNull && !autoPk,
        useDefault: autoPk || hasDefault,
      };
    }
    setInsertDraft(draft);
    setShowInsertModal(true);
  };

  const insertErrors = useMemo(() => {
    const errs: Record<string, string> = {};
    if (!structure) return errs;
    for (const c of structure.columns) {
      const d = insertDraft[c.name];
      if (!d || d.useDefault) continue;
      const err = validateBrowserCell(d.raw, c, d.isNull);
      if (err) errs[c.name] = err;
    }
    return errs;
  }, [insertDraft, structure]);

  const submitInsertRow = () => {
    if (!structure || Object.keys(insertErrors).length > 0) return;
    const values: Record<string, unknown> = {};
    for (const c of structure.columns) {
      const d = insertDraft[c.name];
      if (!d || d.useDefault) continue;
      values[c.name] = coerceSqlValue(d.raw, c.type, d.isNull);
    }
    getVsCodeApi().postMessage({ type: 'sqliteInsertRow', table: structure.name, values });
    setShowInsertModal(false);
  };

  const deleteSelectedRows = () => {
    if (!browseData || selectedRows.size === 0 || !currentWritableOps.canDelete) return;
    if (!window.confirm(`Xóa ${selectedRows.size} dòng đã chọn khỏi "${browseData.name}"?`)) return;
    if (!browseData.isWithoutRowid && browseData.objectType === 'table' && browseData.hasRowidColumn) {
      const rowidIdx = browseData.columns.indexOf(ROWID_ALIAS);
      const rowids = Array.from(selectedRows)
        .map((rIdx) => browseData.rows[rIdx]?.[rowidIdx])
        .filter((v): v is number | string => v !== undefined && v !== null);
      getVsCodeApi().postMessage({
        type: 'sqliteDeleteRows',
        table: browseData.name,
        isWithoutRowid: false,
        rowids,
      });
    } else {
      const pkRows = Array.from(selectedRows).map((rIdx) => {
        const row = browseData.rows[rIdx];
        return browseData.pkColumns.map((pk) => {
          const idx = browseData.columns.indexOf(pk);
          return { col: pk, val: idx === -1 ? null : row?.[idx] };
        });
      });
      getVsCodeApi().postMessage({
        type: 'sqliteDeleteRows',
        table: browseData.name,
        isWithoutRowid: true,
        pkRows,
      });
    }
  };

  const runSqlQuery = () => {
    const trimmed = sqlInput.trim();
    if (!trimmed || sqlRunning) return;
    setSqlHistory((prev) => [trimmed, ...prev.filter((q) => q !== trimmed)].slice(0, 15));
    const qId = `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setSqlRunning(true);
    setActiveQueryId(qId);
    setSqlError(null);
    getVsCodeApi().postMessage({ type: 'sqliteRunSql', queryId: qId, sql: sqlInput, maxRows: 500 });
  };

  const sqlSuggestions = useMemo(() => {
    const m = sqlInput.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
    const prefix = (m?.[1] ?? '').toLowerCase();
    const candidates: Array<{ label: string; kind: 'table' | 'col' | 'kw' }> = [];
    const seen = new Set<string>();
    const add = (label: string, kind: 'table' | 'col' | 'kw') => {
      const k = label.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      candidates.push({ label, kind });
    };
    for (const t of overview?.tables ?? []) add(t.name, 'table');
    for (const c of structure?.columns ?? []) add(c.name, 'col');
    for (const kw of ['SELECT', 'FROM', 'WHERE', 'ORDER BY', 'GROUP BY', 'LIMIT', 'JOIN', 'LEFT JOIN', 'COUNT(*)', 'DISTINCT']) {
      add(kw, 'kw');
    }
    if (!prefix) return candidates.slice(0, 10);
    return candidates
      .filter((c) => c.label.toLowerCase().startsWith(prefix) && c.label.toLowerCase() !== prefix)
      .slice(0, 10);
  }, [sqlInput, overview?.tables, structure?.columns]);

  const applySqlSuggestion = (token: string) => {
    const replaced = sqlInput.replace(/([A-Za-z_][A-Za-z0-9_]*)$/, '');
    const needsSpace = replaced.length > 0 && !/\s|\($/.test(replaced) ? ' ' : '';
    setSqlInput(`${replaced}${needsSpace}${token} `);
  };

  const cancelSqlQuery = () => {
    if (!activeQueryId) return;
    getVsCodeApi().postMessage({ type: 'sqliteCancelSql', queryId: activeQueryId });
  };

  const copyBrowseMarkdown = () => {
    if (!browseData) return;
    const cols = visibleColumns.map((c) => c.name);
    const rows = browseData.rows.map((r) => visibleColumns.map((c) => r[c.idx]));
    getVsCodeApi().postMessage({
      type: 'sqliteCopyMarkdown',
      tableName: browseData.name,
      columns: cols,
      rows,
    });
  };

  const runIntegrity = () => {
    setIntegrityLoading(true);
    setIntegrityError(null);
    getVsCodeApi().postMessage({ type: 'sqliteIntegrityCheck' });
  };

  const submitCreateTable = () => {
    const cleanName = newTableName.trim();
    const cols: SqliteColumnDefDto[] = newCols
      .filter((c) => c.name.trim().length > 0)
      .map((c) => ({
        name: c.name.trim(),
        type: c.type.trim() || 'TEXT',
        notNull: c.notNull,
        primaryKey: c.primaryKey,
        autoIncrement: c.primaryKey && c.autoIncrement && /INTEGER/i.test(c.type),
        defaultValue: c.defaultValue.trim() || undefined,
      }));
    if (!cleanName || cols.length === 0) {
      setMutationBanner({ kind: 'err', text: 'Nhập tên bảng và ít nhất 1 cột.' });
      return;
    }
    getVsCodeApi().postMessage({
      type: 'sqliteAlterStructure',
      alter: { action: 'createTable', table: cleanName, columns: cols, withoutRowid: newTableWithoutRowid },
    });
    setShowCreateTableModal(false);
    setNewTableName('');
  };

  const submitAddColumn = () => {
    if (!structure || !addColDraft.name.trim()) return;
    getVsCodeApi().postMessage({
      type: 'sqliteAlterStructure',
      alter: {
        action: 'addColumn',
        table: structure.name,
        column: {
          name: addColDraft.name.trim(),
          type: addColDraft.type.trim() || 'TEXT',
          notNull: addColDraft.notNull,
          defaultValue: addColDraft.defaultValue.trim() || undefined,
        },
      },
    });
    setShowAddColModal(false);
    setAddColDraft({ name: '', type: 'TEXT', notNull: false, primaryKey: false, autoIncrement: false, defaultValue: '' });
  };

  const dropTable = (name: string) => {
    if (!window.confirm(`Xóa vĩnh viễn bảng "${name}"? (Chưa ghi file cho tới khi Save)`)) return;
    getVsCodeApi().postMessage({
      type: 'sqliteAlterStructure',
      alter: { action: 'dropTable', table: name, ifExists: true },
    });
  };

  const dropColumn = (colName: string) => {
    if (!structure) return;
    if (!window.confirm(`Xóa cột "${colName}" khỏi "${structure.name}"?`)) return;
    getVsCodeApi().postMessage({
      type: 'sqliteAlterStructure',
      alter: { action: 'dropColumn', table: structure.name, column: colName },
    });
  };

  if (payload.overWasmCap) {
    return (
      <div className="ufv-center-state">
        <div className="ufv-error-box">
          <strong>Database vượt giới hạn 500 MB WASM</strong>
          <p>{payload.headerSummary}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="ufv-db-shell">
      <aside className="ufv-db-sidebar">
        <div className="ufv-db-sidebar-head">
          <div className="ufv-db-sidebar-title">
            <span>Database</span>
            <span className="ufv-badge">{overview ? `v${overview.sqliteVersion}` : 'SQLite'}</span>
          </div>
          {canEdit && (
            <button className="ufv-btn ufv-btn-primary" onClick={() => setShowCreateTableModal(true)}>
              + Bảng
            </button>
          )}
        </div>

        <div className="ufv-db-object-list">
          {(overview?.tables ?? []).map((t) => (
            <button
              key={t.name}
              className={`ufv-db-obj-btn ${activeTable === t.name ? 'ufv-db-obj-active' : ''}`}
              onClick={() => selectTable(t.name, activeTab === 'overview')}
            >
              <span className="ufv-db-obj-main">
                <span className={`ufv-kind-tag ${t.type === 'view' ? 'ufv-kind-view' : 'ufv-kind-table'}`}>
                  {t.type === 'view' ? 'V' : 'T'}
                </span>
                <span className="ufv-db-obj-name">{t.name}</span>
              </span>
              <span className="ufv-meta-muted">{t.rowCount >= 0 ? t.rowCount : '?'}</span>
            </button>
          ))}
          {overview && overview.tables.length === 0 && (
            <p className="ufv-meta-muted ufv-db-empty">Chưa có bảng hay view nào.</p>
          )}
        </div>
      </aside>

      <main className="ufv-db-main">
        <nav className="ufv-db-tabs">
          <button
            className={`ufv-db-tab ${activeTab === 'overview' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            Overview
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'structure' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('structure')}
            disabled={!activeTable}
          >
            Structure
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'browse' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('browse')}
            disabled={!activeTable}
          >
            Browse{activeTable ? `: ${activeTable}` : ''}
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'erd' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => {
              setActiveTab('erd');
              setErdLoading(true);
              setErdError(null);
              getVsCodeApi().postMessage({ type: 'sqliteGetErd' });
            }}
          >
            ERD
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'sql' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('sql')}
          >
            SQL
          </button>
          <span className="ufv-spacer" />
          <span className={`ufv-badge ${canEdit ? 'ufv-badge-warn' : ''}`}>
            {canEdit ? '✏ Edit Mode' : '🔒 PRAGMA query_only = ON'}
          </span>
        </nav>

        {triggerBanner && (
          <div className="ufv-banner ufv-banner-info">
            <span>⚡ {triggerBanner}</span>
            <button
              className="ufv-btn"
              onClick={() => {
                setTriggerBanner(null);
                runBrowseRefresh();
              }}
            >
              Tải lại
            </button>
            <button className="ufv-btn ufv-btn-ghost" onClick={() => setTriggerBanner(null)}>
              ✕
            </button>
          </div>
        )}

        {mutationBanner && (
          <div className={`ufv-banner ${mutationBanner.kind === 'err' ? 'ufv-banner-err' : mutationBanner.kind === 'ok' ? 'ufv-banner-ok' : ''}`}>
            <span>{mutationBanner.text}</span>
            <button className="ufv-btn ufv-btn-ghost" onClick={() => setMutationBanner(null)}>
              ✕
            </button>
          </div>
        )}

        {activeTab === 'overview' && (
          <div className="ufv-db-scroll">
            <div className="ufv-db-stats-grid">
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">SQLite Engine</span>
                <strong className="ufv-stat-val">{overview?.sqliteVersion ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">Tables / Views</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.tableCount} / ${overview.viewCount}` : '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">Indexes / Triggers</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.indexCount} / ${overview.triggerCount}` : '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">File Size</span>
                <strong className="ufv-stat-val">{formatBytes(payload.fileSize)}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">Encoding</span>
                <strong className="ufv-stat-val">{overview?.encoding ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">Journal Mode</span>
                <strong className="ufv-stat-val">{overview?.journalMode ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">Page Size / Count</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.pageSize} B × ${overview.pageCount}` : '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">user_version / schema</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.userVersion} / ${overview.schemaVersion}` : '—'}
                </strong>
              </div>
            </div>

            <section className="ufv-info-card ufv-db-section">
              <div className="ufv-db-section-head">
                <strong>Kiểm tra toàn vẹn &amp; Khóa ngoại</strong>
                <button className="ufv-btn ufv-btn-primary" onClick={runIntegrity} disabled={integrityLoading}>
                  {integrityLoading ? 'Đang kiểm tra…' : 'Run Integrity & FK Check'}
                </button>
              </div>
              {integrityError && <div className="ufv-error-box">{integrityError}</div>}
              {integrity && (
                <div className="ufv-db-integrity">
                  <div className={`ufv-badge ${integrity.ok ? 'ufv-badge-ok' : 'ufv-badge-warn'}`}>
                    {integrity.ok ? '✓ Database OK (0 lỗi)' : '⚠ Phát hiện vấn đề toàn vẹn / FK'}
                  </div>
                  <div className="ufv-meta-muted">
                    PRAGMA integrity_check: {integrity.integrityMessages.join(', ')}
                  </div>
                  {integrity.foreignKeyViolations.length > 0 && (
                    <table className="ufv-table ufv-db-mini-table">
                      <thead>
                        <tr>
                          <th>Table</th>
                          <th>rowid</th>
                          <th>Parent</th>
                          <th>FK ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        {integrity.foreignKeyViolations.map((v, i) => (
                          <tr key={i}>
                            <td>{v.table}</td>
                            <td>{v.rowid ?? 'NULL'}</td>
                            <td>{v.parent}</td>
                            <td>{v.fkid}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === 'structure' && structure && (
          <div className="ufv-db-scroll">
            <div className="ufv-db-section-head">
              <div className="ufv-db-obj-heading">
                <span className={`ufv-kind-tag ${structure.objectType === 'view' ? 'ufv-kind-view' : 'ufv-kind-table'}`}>
                  {structure.objectType.toUpperCase()}
                </span>
                <h3>{structure.name}</h3>
                {structure.isWithoutRowid && <span className="ufv-badge">WITHOUT ROWID</span>}
              </div>
              <div className="ufv-actions-group">
                {canEdit && structure.objectType === 'table' && (
                  <>
                    <button className="ufv-btn ufv-btn-primary" onClick={() => setShowAddColModal(true)}>
                      + Cột
                    </button>
                    <button className="ufv-btn ufv-btn-danger" onClick={() => dropTable(structure.name)}>
                      Xóa bảng
                    </button>
                  </>
                )}
              </div>
            </div>

            {structure.objectType === 'view' && (
              <div className="ufv-banner ufv-banner-info">
                <span>
                  VIEW chỉ đọc mặc định — quyền ghi qua INSTEAD OF trigger:{' '}
                  INSERT {structure.writableOps.canInsert ? '✓' : '✕'} ·{' '}
                  UPDATE {structure.writableOps.canUpdate ? '✓' : '✕'} ·{' '}
                  DELETE {structure.writableOps.canDelete ? '✓' : '✕'}
                </span>
              </div>
            )}

            <div className="ufv-info-card ufv-db-section">
              <h4>Cột ({structure.columns.length})</h4>
              <table className="ufv-table ufv-db-mini-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Tên cột</th>
                    <th>Kiểu</th>
                    <th>Ràng buộc</th>
                    <th>Default</th>
                    {canEdit && structure.objectType === 'table' && <th>Thao tác</th>}
                  </tr>
                </thead>
                <tbody>
                  {structure.columns.map((c) => (
                    <tr key={c.name}>
                      <td>{c.cid}</td>
                      <td>
                        <strong>{c.name}</strong>
                      </td>
                      <td>{c.type || 'ANY'}</td>
                      <td className="ufv-db-badges">
                        {c.pk > 0 && <span className="ufv-key-pill ufv-key-pk">PK</span>}
                        {fkColSet.has(c.name) && <span className="ufv-key-pill ufv-key-fk">FK</span>}
                        {c.notNull && <span className="ufv-key-pill">NOT NULL</span>}
                      </td>
                      <td>{c.defaultValue ?? '—'}</td>
                      {canEdit && structure.objectType === 'table' && (
                        <td>
                          <button
                            className="ufv-btn ufv-btn-danger"
                            onClick={() => dropColumn(c.name)}
                            disabled={c.pk > 0}
                            title={c.pk > 0 ? 'Không xóa trực tiếp cột PK' : 'Xóa cột'}
                          >
                            Xóa
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {structure.foreignKeys.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>Foreign Keys ({structure.foreignKeys.length})</h4>
                <table className="ufv-table ufv-db-mini-table">
                  <thead>
                    <tr>
                      <th>Cột gốc</th>
                      <th>Tham chiếu</th>
                      <th>ON UPDATE</th>
                      <th>ON DELETE</th>
                    </tr>
                  </thead>
                  <tbody>
                    {structure.foreignKeys.map((fk, i) => (
                      <tr key={i}>
                        <td>{fk.from}</td>
                        <td>
                          {fk.table}.{fk.to ?? '(PK)'}
                        </td>
                        <td>{fk.onUpdate}</td>
                        <td>{fk.onDelete}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {structure.indexes.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>Indexes ({structure.indexes.length})</h4>
                <table className="ufv-table ufv-db-mini-table">
                  <thead>
                    <tr>
                      <th>Tên</th>
                      <th>Unique</th>
                      <th>Cột</th>
                      <th>Origin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {structure.indexes.map((idx) => (
                      <tr key={idx.name}>
                        <td>{idx.name}</td>
                        <td>{idx.unique ? 'UNIQUE' : '—'}</td>
                        <td>{idx.columns.join(', ')}</td>
                        <td>{idx.origin}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {structure.triggers.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>Triggers ({structure.triggers.length})</h4>
                {structure.triggers.map((tr) => (
                  <div key={tr.name} className="ufv-db-ddl-block">
                    <strong>{tr.name}</strong>
                    <pre className="ufv-code-pre ufv-enc-pre">{tr.sql ?? ''}</pre>
                  </div>
                ))}
              </div>
            )}

            <div className="ufv-info-card ufv-db-section">
              <h4>DDL gốc</h4>
              <pre className="ufv-code-pre ufv-enc-pre">{structure.ddl ?? '(Không có DDL)'}</pre>
            </div>
          </div>
        )}

        {activeTab === 'browse' && browseData && (
          <div className="ufv-db-browse">
            <div className="ufv-sheet-bar">
              <input
                className="ufv-input ufv-search-input"
                placeholder="Lọc dữ liệu…"
                value={browseFilter}
                onChange={(e) => setBrowseFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') runBrowseRefresh(0, browseFilter);
                }}
              />
              <button className="ufv-btn" onClick={() => runBrowseRefresh(0, browseFilter)}>
                Lọc
              </button>
              {currentWritableOps.canInsert && (
                <button className="ufv-btn ufv-btn-primary" onClick={openInsertDialog}>
                  + Thêm dòng
                </button>
              )}
              {currentWritableOps.canDelete && selectedRows.size > 0 && (
                <button className="ufv-btn ufv-btn-danger" onClick={deleteSelectedRows}>
                  Xóa ({selectedRows.size})
                </button>
              )}
              <button className="ufv-btn" onClick={copyBrowseMarkdown} title="Copy Safe Markdown (Untrusted Data Fence)">
                Copy Safe MD
              </button>
              <span className="ufv-spacer" />
              <span className="ufv-meta-muted">
                {browseData.totalRows === 0
                  ? '0 dòng'
                  : `${browseData.offset + 1}–${browseData.offset + browseData.rows.length} / ${browseData.totalRows}`}
              </span>
              <button
                className="ufv-btn"
                disabled={browseData.offset === 0}
                onClick={() => runBrowseRefresh(Math.max(0, browseData.offset - 200))}
              >
                ‹ Prev
              </button>
              <button
                className="ufv-btn"
                disabled={!browseData.truncated}
                onClick={() => runBrowseRefresh(browseData.offset + 200)}
              >
                Next ›
              </button>
            </div>

            {browseData.objectType === 'view' && !currentWritableOps.canUpdate && !currentWritableOps.canInsert && (
              <div className="ufv-banner ufv-banner-info">
                <span>VIEW không có INSTEAD OF trigger — chế độ Browse chỉ đọc.</span>
              </div>
            )}

            <div className="ufv-table-wrap">
              <table className="ufv-table">
                <thead>
                  <tr>
                    {currentWritableOps.canDelete && <th className="ufv-row-num">✓</th>}
                    <th className="ufv-row-num">#</th>
                    {visibleColumns.map((col) => (
                      <th key={col.name} className="ufv-sortable-th" onClick={() => toggleSort(col.name)}>
                        {col.name}
                        {sortCol === col.name ? (sortAsc ? ' ▲' : ' ▼') : ''}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {browseData.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {currentWritableOps.canDelete && (
                        <td className="ufv-row-num">
                          <input
                            type="checkbox"
                            checked={selectedRows.has(rIdx)}
                            onChange={(e) => {
                              const next = new Set(selectedRows);
                              if (e.target.checked) next.add(rIdx);
                              else next.delete(rIdx);
                              setSelectedRows(next);
                            }}
                          />
                        </td>
                      )}
                      <td className="ufv-row-num">{browseData.offset + rIdx + 1}</td>
                      {visibleColumns.map((col) => {
                        const rawVal = row[col.idx];
                        const isEditing =
                          editingCell?.rowIdx === rIdx && editingCell.colIdx === col.idx;
                        return (
                          <td
                            key={col.name}
                            onDoubleClick={() => {
                              if (!currentWritableOps.canUpdate) return;
                              setEditingCell({
                                rowIdx: rIdx,
                                colIdx: col.idx,
                                val: rawVal === null || rawVal === undefined ? '' : String(rawVal),
                                isNull: rawVal === null || rawVal === undefined,
                              });
                            }}
                            title={currentWritableOps.canUpdate ? 'Double-click để sửa' : undefined}
                          >
                            {isEditing ? (
                              <div className="ufv-inline-edit-wrap">
                                <input
                                  className="ufv-cell-editor"
                                  autoFocus
                                  disabled={editingCell.isNull}
                                  value={editingCell.val}
                                  onChange={(e) =>
                                    setEditingCell({ ...editingCell, val: e.target.value })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') commitInlineEdit();
                                    if (e.key === 'Escape') setEditingCell(null);
                                  }}
                                />
                                <label className="ufv-null-toggle">
                                  <input
                                    type="checkbox"
                                    checked={editingCell.isNull}
                                    onChange={(e) =>
                                      setEditingCell({ ...editingCell, isNull: e.target.checked })
                                    }
                                  />
                                  NULL
                                </label>
                                <button className="ufv-btn ufv-btn-primary" onClick={commitInlineEdit}>
                                  ✓
                                </button>
                              </div>
                            ) : rawVal === null || rawVal === undefined ? (
                              <span className="ufv-null-badge">NULL</span>
                            ) : (
                              formatCellValue(rawVal)
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {browseData.rows.length === 0 && (
                    <tr>
                      <td colSpan={visibleColumns.length + 2} className="ufv-meta-muted">
                        Không có dòng nào.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'erd' && (
          <div className="ufv-db-browse">
            {erdLoading && !erdData && (
              <div className="ufv-center-state">Đang tạo sơ đồ quan hệ bảng (ERD)…</div>
            )}
            {erdError && <div className="ufv-error-box">{erdError}</div>}
            {erdData && (
              <ErdDesigner
                graph={erdData}
                onSelectTable={(name) => selectTable(name, true)}
              />
            )}
          </div>
        )}

        {activeTab === 'sql' && (
          <div className="ufv-sql-main">
            <textarea
              className="ufv-sql-editor"
              value={sqlInput}
              onChange={(e) => setSqlInput(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  runSqlQuery();
                } else if (e.key === 'Tab' && sqlSuggestions.length > 0) {
                  e.preventDefault();
                  applySqlSuggestion(sqlSuggestions[0].label);
                }
              }}
              placeholder={
                canEdit
                  ? 'Chạy SQL (Ctrl+Enter · Tab để chèn gợi ý · tối đa 500 dòng)…'
                  : 'Chạy SQL chỉ đọc (PRAGMA query_only = ON · Ctrl+Enter · Tab chèn gợi ý)…'
              }
            />
            {sqlSuggestions.length > 0 && (
              <div className="ufv-sql-ac-bar">
                <span className="ufv-meta-muted">Gợi ý (Tab):</span>
                {sqlSuggestions.map((s) => (
                  <button
                    key={`${s.kind}_${s.label}`}
                    className="ufv-btn ufv-btn-ghost"
                    onClick={() => applySqlSuggestion(s.label)}
                    title={s.kind === 'table' ? 'Bảng/View' : s.kind === 'col' ? 'Cột' : 'Từ khóa SQL'}
                  >
                    {s.kind === 'table' ? '⊞ ' : s.kind === 'col' ? '◦ ' : ''}
                    {s.label}
                  </button>
                ))}
              </div>
            )}
            <div className="ufv-sheet-bar">
              <button className="ufv-btn ufv-btn-primary" onClick={runSqlQuery} disabled={sqlRunning}>
                {sqlRunning ? 'Đang chạy…' : '▶ Run SQL (Ctrl+Enter)'}
              </button>
              {sqlRunning && (
                <button className="ufv-btn ufv-btn-danger" onClick={cancelSqlQuery}>
                  ■ Cancel
                </button>
              )}
              {sqlHistory.length > 0 && (
                <select
                  className="ufv-select"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) setSqlInput(e.target.value);
                  }}
                  title="Lịch sử truy vấn SQL trong phiên"
                >
                  <option value="">Lịch sử ({sqlHistory.length})…</option>
                  {sqlHistory.map((h, i) => (
                    <option key={i} value={h}>
                      {h.replace(/\s+/g, ' ').slice(0, 64)}
                    </option>
                  ))}
                </select>
              )}
              <span className="ufv-badge">Cap: 500 dòng</span>
              {sqlResult?.truncated && (
                <span className="ufv-badge ufv-badge-warn">Đã cắt ở 500 dòng đầu</span>
              )}
              {sqlResult && sqlResult.rows.length === 0 && (
                <span className="ufv-meta-muted">
                  Ảnh hưởng: {Math.max(sqlResult.rowsModified, sqlResult.totalChangesDelta)} dòng
                </span>
              )}
            </div>

            {sqlError && <div className="ufv-error-box">{sqlError}</div>}

            <div className="ufv-table-wrap">
              {sqlResult && sqlResult.columns.length > 0 ? (
                <table className="ufv-table">
                  <thead>
                    <tr>
                      <th className="ufv-row-num">#</th>
                      {sqlResult.columns.map((c, idx) => (
                        <th key={idx}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sqlResult.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        <td className="ufv-row-num">{rIdx + 1}</td>
                        {row.map((v, cIdx) => (
                          <td key={cIdx}>
                            {v === null || v === undefined ? (
                              <span className="ufv-null-badge">NULL</span>
                            ) : (
                              formatCellValue(v)
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="ufv-meta-muted ufv-db-empty">
                  Chạy câu lệnh SQL để xem kết quả. Truy vấn chạy trong Worker riêng nên có thể Cancel bất kỳ lúc nào.
                </p>
              )}
            </div>
          </div>
        )}
      </main>

      {showInsertModal && structure && (
        <div className="ufv-modal-backdrop" onClick={() => setShowInsertModal(false)}>
          <div className="ufv-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">+ Thêm dòng vào "{structure.name}"</h3>
            <div className="ufv-form-grid">
              {structure.columns.map((c) => {
                const d = insertDraft[c.name] ?? { raw: '', isNull: false, useDefault: false };
                const err = insertErrors[c.name];
                return (
                  <div key={c.name} className="ufv-form-row">
                    <div className="ufv-form-label">
                      <strong>{c.name}</strong>
                      <span className="ufv-meta-muted">
                        {c.type || 'ANY'}
                        {c.pk > 0 ? ' · PK' : ''}
                        {c.notNull ? ' · NOT NULL' : ''}
                        {c.defaultValue !== null ? ` · DEF ${c.defaultValue}` : ''}
                      </span>
                    </div>
                    <div className="ufv-form-control">
                      <input
                        className="ufv-input ufv-grow"
                        disabled={d.isNull || d.useDefault}
                        value={d.raw}
                        placeholder={d.useDefault ? '(Dùng DEFAULT / AUTO)' : d.isNull ? 'NULL' : ''}
                        onChange={(e) =>
                          setInsertDraft({
                            ...insertDraft,
                            [c.name]: { ...d, raw: e.target.value, isNull: false },
                          })
                        }
                      />
                      <label className="ufv-null-toggle">
                        <input
                          type="checkbox"
                          checked={d.isNull}
                          disabled={d.useDefault}
                          onChange={(e) =>
                            setInsertDraft({
                              ...insertDraft,
                              [c.name]: { ...d, isNull: e.target.checked },
                            })
                          }
                        />
                        NULL
                      </label>
                      <label className="ufv-null-toggle">
                        <input
                          type="checkbox"
                          checked={d.useDefault}
                          onChange={(e) =>
                            setInsertDraft({
                              ...insertDraft,
                              [c.name]: { ...d, useDefault: e.target.checked, isNull: false },
                            })
                          }
                        />
                        DEF
                      </label>
                    </div>
                    {err && <span className="ufv-field-error">{err}</span>}
                  </div>
                );
              })}
            </div>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowInsertModal(false)}>
                Hủy
              </button>
              <button
                className="ufv-btn ufv-btn-primary"
                disabled={Object.keys(insertErrors).length > 0}
                onClick={submitInsertRow}
              >
                Thêm dòng
              </button>
            </div>
          </div>
        </div>
      )}

      {showCreateTableModal && (
        <div className="ufv-modal-backdrop" onClick={() => setShowCreateTableModal(false)}>
          <div className="ufv-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">+ Tạo bảng mới</h3>
            <div className="ufv-form-row">
              <label className="ufv-form-label">Tên bảng</label>
              <input
                className="ufv-input"
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
                placeholder="vd: users"
              />
            </div>
            <label className="ufv-null-toggle ufv-db-check">
              <input
                type="checkbox"
                checked={newTableWithoutRowid}
                onChange={(e) => setNewTableWithoutRowid(e.target.checked)}
              />
              WITHOUT ROWID
            </label>
            <div className="ufv-col-draft-list">
              {newCols.map((col, idx) => (
                <div key={idx} className="ufv-col-draft-row">
                  <input
                    className="ufv-input"
                    placeholder="Tên cột"
                    value={col.name}
                    onChange={(e) => {
                      const next = [...newCols];
                      next[idx] = { ...col, name: e.target.value };
                      setNewCols(next);
                    }}
                  />
                  <select
                    className="ufv-select"
                    value={col.type}
                    onChange={(e) => {
                      const next = [...newCols];
                      next[idx] = { ...col, type: e.target.value };
                      setNewCols(next);
                    }}
                  >
                    {SQLITE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <label className="ufv-null-toggle">
                    <input
                      type="checkbox"
                      checked={col.primaryKey}
                      onChange={(e) => {
                        const next = [...newCols];
                        next[idx] = { ...col, primaryKey: e.target.checked };
                        setNewCols(next);
                      }}
                    />
                    PK
                  </label>
                  <label className="ufv-null-toggle">
                    <input
                      type="checkbox"
                      checked={col.notNull}
                      onChange={(e) => {
                        const next = [...newCols];
                        next[idx] = { ...col, notNull: e.target.checked };
                        setNewCols(next);
                      }}
                    />
                    NN
                  </label>
                  <button
                    className="ufv-btn ufv-btn-danger"
                    onClick={() => setNewCols(newCols.filter((_, i) => i !== idx))}
                    disabled={newCols.length <= 1}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
            <button
              className="ufv-btn"
              onClick={() =>
                setNewCols([
                  ...newCols,
                  { name: '', type: 'TEXT', notNull: false, primaryKey: false, autoIncrement: false, defaultValue: '' },
                ])
              }
            >
              + Thêm cột
            </button>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowCreateTableModal(false)}>
                Hủy
              </button>
              <button className="ufv-btn ufv-btn-primary" onClick={submitCreateTable}>
                Tạo bảng
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddColModal && structure && (
        <div className="ufv-modal-backdrop" onClick={() => setShowAddColModal(false)}>
          <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">+ Thêm cột vào "{structure.name}"</h3>
            <div className="ufv-form-grid">
              <input
                className="ufv-input"
                placeholder="Tên cột mới"
                value={addColDraft.name}
                onChange={(e) => setAddColDraft({ ...addColDraft, name: e.target.value })}
              />
              <select
                className="ufv-select"
                value={addColDraft.type}
                onChange={(e) => setAddColDraft({ ...addColDraft, type: e.target.value })}
              >
                {SQLITE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <input
                className="ufv-input"
                placeholder="DEFAULT (tùy chọn, vd: 'abc' hoặc 0)"
                value={addColDraft.defaultValue}
                onChange={(e) => setAddColDraft({ ...addColDraft, defaultValue: e.target.value })}
              />
              <label className="ufv-null-toggle">
                <input
                  type="checkbox"
                  checked={addColDraft.notNull}
                  onChange={(e) => setAddColDraft({ ...addColDraft, notNull: e.target.checked })}
                />
                NOT NULL
              </label>
            </div>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowAddColModal(false)}>
                Hủy
              </button>
              <button className="ufv-btn ufv-btn-primary" onClick={submitAddColumn}>
                Thêm cột
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
