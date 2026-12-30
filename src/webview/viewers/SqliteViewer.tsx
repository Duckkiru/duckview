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
import { matchesSmartText } from '../../core/textSearch';
import { DialogModal, useDialogModal } from '../components/DialogModal';
import { HighlightText } from '../components/HighlightText';
import { Icon } from '../components/Icons';
import { SearchBar } from '../components/SearchBar';
import { useI18n, type I18nContextValue } from '../i18n';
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
  t: I18nContextValue['t'],
): string | null {
  const hasDefault = col.defaultValue !== null && col.defaultValue !== '';
  if (isNull) {
    if (col.notNull && !hasDefault) {
      return t('sqlite.valNotNull', { col: col.name });
    }
    return null;
  }
  const upper = col.type.trim().toUpperCase();
  if (/\b(?:INT|INTEGER|TINYINT|SMALLINT|MEDIUMINT|BIGINT|INT2|INT8)\b/.test(upper)) {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (col.notNull && !hasDefault) return t('sqlite.valRequired', { col: col.name });
      if (hasDefault) return null;
      return t('sqlite.valIntOrNull', { col: col.name });
    }
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return t('sqlite.valIntInvalid', { col: col.name, type: col.type });
    }
    try {
      const n = BigInt(trimmed);
      if (n < INT64_MIN || n > INT64_MAX) {
        return t('sqlite.valInt64Range', { col: col.name });
      }
    } catch {
      return t('sqlite.valIntMalformed', { col: col.name });
    }
    return null;
  }
  if (/\b(?:REAL|FLOAT|DOUBLE|NUMERIC|DECIMAL)\b/.test(upper)) {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (col.notNull && !hasDefault) return t('sqlite.valRequired', { col: col.name });
      if (hasDefault) return null;
      return t('sqlite.valNumOrNull', { col: col.name });
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed) || !Number.isFinite(Number(trimmed))) {
      return t('sqlite.valNumInvalid', { col: col.name, type: col.type });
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
  const { t } = useI18n();
  const { dialog, setDialog, closeDialog } = useDialogModal();
  const [overview, setOverview] = useState<SqliteOverviewInfo | null>(payload.overview ?? null);
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('overview');
  const [activeTable, setActiveTable] = useState<string | null>(payload.overview?.tables[0]?.name ?? null);
  const [structure, setStructure] = useState<SqliteStructureInfo | null>(null);
  const [browseData, setBrowseData] = useState<SqliteBrowseData | null>(null);
  const [sidebarFilter, setSidebarFilter] = useState('');
  const [browseFilter, setBrowseFilter] = useState('');
  const [browseFilterCol, setBrowseFilterCol] = useState<string>('');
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
    opts?: { offset?: number; filter?: string; filterCol?: string; sortCol?: string; sortAsc?: boolean },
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
      filterCol: opts?.filterCol || undefined,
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
            setSqlError(msg.error ?? (msg.cancelled ? t('sqlite.sqlCancelled') : t('sqlite.sqlError')));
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
              text: t('sqlite.mutationOk', {
                op: msg.op,
                count: Math.max(msg.rowsModified, msg.totalChangesDelta),
              }),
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
            setIntegrityError(msg.error ?? t('sqlite.integrityFailed'));
          }
          break;
        case 'sqliteErdResult':
          setErdLoading(false);
          if (msg.data) {
            setErdData(msg.data);
            setErdError(null);
          } else {
            setErdError(msg.error ?? t('sqlite.erdFailed'));
          }
          break;
        case 'sqliteTriggerInvalidated':
          setTriggerBanner(msg.message);
          break;
      }
    });
    return unsub;
  }, [activeTable, browseOffset, browseFilter, sortCol, sortAsc, t]);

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
    setBrowseFilterCol('');
    setBrowseOffset(0);
    setSortCol(undefined);
    setSortAsc(true);
    setSqlInput(`SELECT * FROM "${name.replace(/"/g, '""')}" LIMIT 200;`);
    requestTableData(name, { offset: 0, filter: '', filterCol: '' });
    if (switchToBrowse) setActiveTab('browse');
  };

  const runBrowseRefresh = (
    offset = browseOffset,
    nextFilter = browseFilter,
    nextSortCol = sortCol,
    nextSortAsc = sortAsc,
    nextFilterCol = browseFilterCol,
  ) => {
    if (!activeTable) return;
    requestTableData(activeTable, {
      offset,
      filter: nextFilter,
      filterCol: nextFilterCol,
      sortCol: nextSortCol,
      sortAsc: nextSortAsc,
    });
  };

  const filteredSidebarTables = useMemo(() => {
    const all = overview?.tables ?? [];
    if (!sidebarFilter.trim()) return all;
    return all.filter((item) => matchesSmartText(item.name, sidebarFilter).matched);
  }, [overview?.tables, sidebarFilter]);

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
    const err = validateBrowserCell(editingCell.val, colMeta, editingCell.isNull, t);
    if (err) {
      setMutationBanner({ kind: 'err', text: err });
      return;
    }
    const loc = buildRowLocator(row);
    if (!loc) {
      setMutationBanner({ kind: 'err', text: t('sqlite.noRowLocator') });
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
      const err = validateBrowserCell(d.raw, c, d.isNull, t);
      if (err) errs[c.name] = err;
    }
    return errs;
  }, [insertDraft, structure, t]);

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

  const performDeleteSelectedRows = () => {
    if (!browseData || selectedRows.size === 0 || !currentWritableOps.canDelete) return;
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
      setMutationBanner({ kind: 'err', text: t('sqlite.createTableNeedName') });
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

  const deleteSelectedRows = () => {
    if (!browseData || selectedRows.size === 0 || !currentWritableOps.canDelete) return;
    setDialog({
      kind: 'confirm',
      title: t('common.delete'),
      message: t('sqlite.deleteRowsConfirm', { count: selectedRows.size, table: browseData.name }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      danger: true,
      onConfirm: performDeleteSelectedRows,
    });
  };

  const dropTable = (name: string) => {
    setDialog({
      kind: 'confirm',
      title: t('sqlite.dropTableBtn'),
      message: t('sqlite.dropTableConfirm', { name }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      danger: true,
      onConfirm: () => {
        getVsCodeApi().postMessage({
          type: 'sqliteAlterStructure',
          alter: { action: 'dropTable', table: name, ifExists: true },
        });
      },
    });
  };

  const dropColumn = (colName: string) => {
    if (!structure) return;
    setDialog({
      kind: 'confirm',
      title: t('sqlite.dropColTitle'),
      message: t('sqlite.dropColConfirm', { col: colName, table: structure.name }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      danger: true,
      onConfirm: () => {
        getVsCodeApi().postMessage({
          type: 'sqliteAlterStructure',
          alter: { action: 'dropColumn', table: structure.name, column: colName },
        });
      },
    });
  };

  if (payload.overWasmCap) {
    return (
      <div className="ufv-center-state">
        <div className="ufv-error-box">
          <strong>{t('sqlite.overWasmCap')}</strong>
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
              {t('sqlite.addTableBtn')}
            </button>
          )}
        </div>

        <SearchBar
          compact
          query={sidebarFilter}
          onQueryChange={setSidebarFilter}
          placeholder={t('search.sidebarFilterPlaceholder')}
        />

        <div className="ufv-db-object-list">
          {filteredSidebarTables.map((tItem) => (
            <button
              key={tItem.name}
              className={`ufv-db-obj-btn ${activeTable === tItem.name ? 'ufv-db-obj-active' : ''}`}
              onClick={() => selectTable(tItem.name, activeTab === 'overview')}
            >
              <span className="ufv-db-obj-main">
                <span className={`ufv-kind-tag ${tItem.type === 'view' ? 'ufv-kind-view' : 'ufv-kind-table'}`}>
                  {tItem.type === 'view' ? 'V' : 'T'}
                </span>
                <span className="ufv-db-obj-name">
                  <HighlightText text={tItem.name} query={sidebarFilter} />
                </span>
              </span>
              <span className="ufv-meta-muted">{tItem.rowCount >= 0 ? tItem.rowCount : '?'}</span>
            </button>
          ))}
          {overview && overview.tables.length === 0 && (
            <p className="ufv-meta-muted ufv-db-empty">{t('sqlite.noTables')}</p>
          )}
        </div>
      </aside>

      <main className="ufv-db-main">
        <nav className="ufv-db-tabs">
          <button
            className={`ufv-db-tab ${activeTab === 'overview' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            {t('common.overview')}
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'structure' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('structure')}
            disabled={!activeTable}
          >
            {t('common.structure')}
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'browse' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('browse')}
            disabled={!activeTable}
          >
            {t('common.browse')}{activeTable ? `: ${activeTable}` : ''}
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
            {canEdit ? t('sqlite.editModeBadge') : t('sqlite.queryOnlyBadge')}
          </span>
        </nav>

        {triggerBanner && (
          <div className="ufv-banner ufv-banner-info">
            <span className="ufv-inline-icon">
              <Icon name="bolt" />
              <span>{triggerBanner}</span>
            </span>
            <button
              className="ufv-btn"
              onClick={() => {
                setTriggerBanner(null);
                runBrowseRefresh();
              }}
            >
              {t('app.reloadBtn')}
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
                <span className="ufv-stat-label">{t('sqlite.statEngine')}</span>
                <strong className="ufv-stat-val">{overview?.sqliteVersion ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statTablesViews')}</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.tableCount} / ${overview.viewCount}` : '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statIndexesTriggers')}</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.indexCount} / ${overview.triggerCount}` : '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statFileSize')}</span>
                <strong className="ufv-stat-val">{formatBytes(payload.fileSize)}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statEncoding')}</span>
                <strong className="ufv-stat-val">{overview?.encoding ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statJournal')}</span>
                <strong className="ufv-stat-val">{overview?.journalMode ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statPages')}</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.pageSize} B × ${overview.pageCount}` : '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statVersions')}</span>
                <strong className="ufv-stat-val">
                  {overview ? `${overview.userVersion} / ${overview.schemaVersion}` : '—'}
                </strong>
              </div>
            </div>

            <section className="ufv-info-card ufv-db-section">
              <div className="ufv-db-section-head">
                <strong>{t('sqlite.integritySection')}</strong>
                <button className="ufv-btn ufv-btn-primary" onClick={runIntegrity} disabled={integrityLoading}>
                  {integrityLoading ? t('sqlite.integrityChecking') : t('sqlite.integrityRunBtn')}
                </button>
              </div>
              {integrityError && <div className="ufv-error-box">{integrityError}</div>}
              {integrity && (
                <div className="ufv-db-integrity">
                  <div className={`ufv-badge ${integrity.ok ? 'ufv-badge-ok' : 'ufv-badge-warn'}`}>
                    {integrity.ok ? t('sqlite.integrityOk') : t('sqlite.integrityWarn')}
                  </div>
                  <div className="ufv-meta-muted">
                    PRAGMA integrity_check: {integrity.integrityMessages.join(', ')}
                  </div>
                  {integrity.foreignKeyViolations.length > 0 && (
                    <div className="ufv-table-scroll">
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
                    </div>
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
                      {t('sqlite.addColBtn')}
                    </button>
                    <button className="ufv-btn ufv-btn-danger" onClick={() => dropTable(structure.name)}>
                      {t('sqlite.dropTableBtn')}
                    </button>
                  </>
                )}
              </div>
            </div>

            {structure.objectType === 'view' && (
              <div className="ufv-banner ufv-banner-info">
                <span>
                  {t('sqlite.viewTriggerInfo')}{' '}
                  INSERT {structure.writableOps.canInsert ? '✓' : '✕'} ·{' '}
                  UPDATE {structure.writableOps.canUpdate ? '✓' : '✕'} ·{' '}
                  DELETE {structure.writableOps.canDelete ? '✓' : '✕'}
                </span>
              </div>
            )}

            <div className="ufv-info-card ufv-db-section">
              <h4>{t('common.columns', { count: structure.columns.length })}</h4>
              <div className="ufv-table-scroll">
                <table className="ufv-table ufv-db-mini-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t('sqlite.colName')}</th>
                    <th>{t('sqlite.colType')}</th>
                    <th>{t('sqlite.colConstraints')}</th>
                    <th>{t('sqlite.colDefault')}</th>
                    {canEdit && structure.objectType === 'table' && <th>{t('sqlite.colActions')}</th>}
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
                      <td>
                        <div className="ufv-db-badges">
                          {c.pk > 0 && <span className="ufv-key-pill ufv-key-pk">PK</span>}
                          {fkColSet.has(c.name) && <span className="ufv-key-pill ufv-key-fk">FK</span>}
                          {c.notNull && <span className="ufv-key-pill">NOT NULL</span>}
                        </div>
                      </td>
                      <td>{c.defaultValue ?? '—'}</td>
                      {canEdit && structure.objectType === 'table' && (
                        <td>
                          <button
                            className="ufv-btn ufv-btn-danger"
                            onClick={() => dropColumn(c.name)}
                            disabled={c.pk > 0}
                            title={c.pk > 0 ? t('sqlite.pkDropDisabled') : t('sqlite.dropColTitle')}
                          >
                            {t('common.delete')}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                </table>
              </div>
            </div>

            {structure.foreignKeys.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('common.foreignKeys', { count: structure.foreignKeys.length })}</h4>
                <div className="ufv-table-scroll">
                  <table className="ufv-table ufv-db-mini-table">
                  <thead>
                    <tr>
                      <th>{t('sqlite.fkFrom')}</th>
                      <th>{t('sqlite.fkRef')}</th>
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
              </div>
            )}

            {structure.indexes.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('common.indexes', { count: structure.indexes.length })}</h4>
                <div className="ufv-table-scroll">
                  <table className="ufv-table ufv-db-mini-table">
                  <thead>
                    <tr>
                      <th>{t('sqlite.idxName')}</th>
                      <th>{t('sqlite.idxUnique')}</th>
                      <th>{t('sqlite.idxCols')}</th>
                      <th>{t('sqlite.idxOrigin')}</th>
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
              </div>
            )}

            {structure.triggers.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('common.triggers', { count: structure.triggers.length })}</h4>
                {structure.triggers.map((tr) => (
                  <div key={tr.name} className="ufv-db-ddl-block">
                    <strong>{tr.name}</strong>
                    <pre className="ufv-code-pre ufv-enc-pre">{tr.sql ?? ''}</pre>
                  </div>
                ))}
              </div>
            )}

            <div className="ufv-info-card ufv-db-section">
              <h4>{t('common.rawDdl')}</h4>
              <pre className="ufv-code-pre ufv-enc-pre">{structure.ddl ?? t('common.noDdl')}</pre>
            </div>
          </div>
        )}

        {activeTab === 'browse' && browseData && (
          <div className="ufv-db-browse">
            <div className="ufv-sheet-bar">
              <SearchBar
                bindCtrlF
                query={browseFilter}
                onQueryChange={(val) => {
                  setBrowseFilter(val);
                  if (!val.trim()) runBrowseRefresh(0, '', sortCol, sortAsc, browseFilterCol);
                }}
                onNext={() => runBrowseRefresh(0, browseFilter, sortCol, sortAsc, browseFilterCol)}
                placeholder={t('sqlite.filterPlaceholder')}
                leading={
                  <select
                    className="ufv-select ufv-filter-col-select"
                    value={browseFilterCol}
                    onChange={(e) => {
                      const nextCol = e.target.value;
                      setBrowseFilterCol(nextCol);
                      if (browseFilter.trim()) {
                        runBrowseRefresh(0, browseFilter, sortCol, sortAsc, nextCol);
                      }
                    }}
                  >
                    <option value="">{t('search.allCols')}</option>
                    {visibleColumns.map((col) => (
                      <option key={col.name} value={col.name}>
                        {col.name}
                      </option>
                    ))}
                  </select>
                }
                trailing={
                  <button
                    className="ufv-btn"
                    onClick={() => runBrowseRefresh(0, browseFilter, sortCol, sortAsc, browseFilterCol)}
                  >
                    {t('common.filter')}
                  </button>
                }
              />
              {currentWritableOps.canInsert && (
                <button className="ufv-btn ufv-btn-primary" onClick={openInsertDialog}>
                  {t('sqlite.addRowBtn')}
                </button>
              )}
              {currentWritableOps.canDelete && selectedRows.size > 0 && (
                <button className="ufv-btn ufv-btn-danger" onClick={deleteSelectedRows}>
                  {t('sqlite.deleteSelectedBtn', { count: selectedRows.size })}
                </button>
              )}
              <button className="ufv-btn" onClick={copyBrowseMarkdown} title={t('sqlite.copySafeMdTitle')}>
                {t('common.copySafeMd')}
              </button>
              <span className="ufv-spacer" />
              <span className="ufv-meta-muted">
                {browseData.totalRows === 0
                  ? t('sqlite.zeroRows')
                  : `${browseData.offset + 1}–${browseData.offset + browseData.rows.length} / ${browseData.totalRows}`}
              </span>
              <button
                className="ufv-btn"
                disabled={browseData.offset === 0}
                onClick={() => runBrowseRefresh(Math.max(0, browseData.offset - 200))}
              >
                ‹ {t('common.prev')}
              </button>
              <button
                className="ufv-btn"
                disabled={!browseData.truncated}
                onClick={() => runBrowseRefresh(browseData.offset + 200)}
              >
                {t('common.next')} ›
              </button>
            </div>

            {browseData.objectType === 'view' && !currentWritableOps.canUpdate && !currentWritableOps.canInsert && (
              <div className="ufv-banner ufv-banner-info">
                <span>{t('sqlite.viewReadOnlyBanner')}</span>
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
                            title={currentWritableOps.canUpdate ? t('sqlite.doubleClickEdit') : undefined}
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
                                  <Icon name="check" />
                                </button>
                                <button className="ufv-btn ufv-btn-ghost" onClick={() => setEditingCell(null)}>
                                  <Icon name="close" />
                                </button>
                              </div>
                            ) : rawVal === null || rawVal === undefined ? (
                              <span className="ufv-null-badge">NULL</span>
                            ) : browseFilter.trim() && (!browseFilterCol || browseFilterCol === col.name) ? (
                              <HighlightText text={formatCellValue(rawVal)} query={browseFilter} />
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
                        {t('sqlite.emptyRows')}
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
              <div className="ufv-center-state">{t('sqlite.erdLoading')}</div>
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
              placeholder={canEdit ? t('sqlite.sqlPlaceholderEdit') : t('sqlite.sqlPlaceholderView')}
            />
            {sqlSuggestions.length > 0 && (
              <div className="ufv-sql-ac-bar">
                <span className="ufv-meta-muted">{t('sqlite.sqlSuggestionsLabel')}</span>
                {sqlSuggestions.map((s) => (
                  <button
                    key={`${s.kind}_${s.label}`}
                    className="ufv-btn ufv-btn-ghost"
                    onClick={() => applySqlSuggestion(s.label)}
                    title={
                      s.kind === 'table'
                        ? t('sqlite.kindTable')
                        : s.kind === 'col'
                          ? t('sqlite.kindCol')
                          : t('sqlite.kindKw')
                    }
                  >
                    {s.kind === 'table' ? '⊞ ' : s.kind === 'col' ? '◦ ' : ''}
                    {s.label}
                  </button>
                ))}
              </div>
            )}
            <div className="ufv-sql-action-bar">
              <button className="ufv-btn ufv-btn-primary" onClick={runSqlQuery} disabled={sqlRunning}>
                {sqlRunning ? t('sqlite.sqlRunning') : t('sqlite.sqlRunBtn')}
              </button>
              {sqlRunning && (
                <button className="ufv-btn ufv-btn-danger" onClick={cancelSqlQuery}>
                  {t('sqlite.sqlCancelBtn')}
                </button>
              )}
              {sqlHistory.length > 0 && (
                <select
                  className="ufv-select"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) setSqlInput(e.target.value);
                  }}
                  title={t('sqlite.sqlHistoryTitle')}
                >
                  <option value="">{t('sqlite.sqlHistoryOption', { count: sqlHistory.length })}</option>
                  {sqlHistory.map((h, i) => (
                    <option key={i} value={h}>
                      {h.replace(/\s+/g, ' ').slice(0, 64)}
                    </option>
                  ))}
                </select>
              )}
              <span className="ufv-badge">{t('sqlite.sqlCapBadge')}</span>
              {sqlResult?.truncated && (
                <span className="ufv-badge ufv-badge-warn">{t('sqlite.sqlTruncatedBadge')}</span>
              )}
              {sqlResult && sqlResult.rows.length === 0 && (
                <span className="ufv-meta-muted">
                  {t('sqlite.sqlAffected', {
                    count: Math.max(sqlResult.rowsModified, sqlResult.totalChangesDelta),
                  })}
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
                  {t('sqlite.sqlEmptyHint')}
                </p>
              )}
            </div>
          </div>
        )}
      </main>

      {showInsertModal && structure && (
        <div className="ufv-modal-backdrop" onClick={() => setShowInsertModal(false)}>
          <div className="ufv-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('sqlite.insertModalTitle', { table: structure.name })}</h3>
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
                        placeholder={d.useDefault ? t('sqlite.useDefaultPlaceholder') : d.isNull ? 'NULL' : ''}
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
                {t('common.cancel')}
              </button>
              <button
                className="ufv-btn ufv-btn-primary"
                disabled={Object.keys(insertErrors).length > 0}
                onClick={submitInsertRow}
              >
                {t('sqlite.insertSubmitBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showCreateTableModal && (
        <div className="ufv-modal-backdrop" onClick={() => setShowCreateTableModal(false)}>
          <div className="ufv-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('sqlite.createTableTitle')}</h3>
            <div className="ufv-form-row">
              <label className="ufv-form-label">{t('sqlite.tableNameLabel')}</label>
              <input
                className="ufv-input"
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
                placeholder={t('sqlite.tableNamePlaceholder')}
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
                    placeholder={t('sqlite.colNamePlaceholder')}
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
                    {SQLITE_TYPES.map((tp) => (
                      <option key={tp} value={tp}>
                        {tp}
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
              {t('sqlite.addColDraftBtn')}
            </button>
            <div className="ufv-modal-actions">
              <button className="ufv-btn" onClick={() => setShowCreateTableModal(false)}>
                {t('common.cancel')}
              </button>
              <button className="ufv-btn ufv-btn-primary" onClick={submitCreateTable}>
                {t('sqlite.createTableSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddColModal && structure && (
        <div className="ufv-modal-backdrop" onClick={() => setShowAddColModal(false)}>
          <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('sqlite.addColModalTitle', { table: structure.name })}</h3>
            <div className="ufv-form-grid">
              <input
                className="ufv-input"
                placeholder={t('sqlite.newColPlaceholder')}
                value={addColDraft.name}
                onChange={(e) => setAddColDraft({ ...addColDraft, name: e.target.value })}
              />
              <select
                className="ufv-select"
                value={addColDraft.type}
                onChange={(e) => setAddColDraft({ ...addColDraft, type: e.target.value })}
              >
                {SQLITE_TYPES.map((tp) => (
                  <option key={tp} value={tp}>
                    {tp}
                  </option>
                ))}
              </select>
              <input
                className="ufv-input"
                placeholder={t('sqlite.defaultOptionalPlaceholder')}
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
                {t('common.cancel')}
              </button>
              <button className="ufv-btn ufv-btn-primary" onClick={submitAddColumn}>
                {t('sqlite.addColSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}
      <DialogModal state={dialog} onClose={closeDialog} />
    </div>
  );
}
