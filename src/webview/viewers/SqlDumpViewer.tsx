// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useState } from 'react';
import type { SqlDumpMutation, SqlDumpPayload, SqliteColumnDefDto } from '../../core/protocol';
import { compileSmartMatcher, matchesSmartText, searchLinesInText } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { Icon } from '../components/Icons';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';
import ErdDesigner from './ErdDesigner';
import type { ErdGraph } from './erdLayout';

interface Props {
  payload: SqlDumpPayload;
  canEdit: boolean;
}

type DumpTab = 'overview' | 'structure' | 'browse' | 'erd' | 'source';

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

export default function SqlDumpViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [dump, setDump] = useState<SqlDumpPayload>(payload);
  const [activeTab, setActiveTab] = useState<DumpTab>('overview');
  const [activeTableName, setActiveTableName] = useState<string | null>(payload.tables[0]?.name ?? null);
  const [sidebarFilter, setSidebarFilter] = useState('');
  const [rowQuery, setRowQuery] = useState('');
  const [rowFilterCol, setRowFilterCol] = useState<number>(-1);
  const [rowMatchExact, setRowMatchExact] = useState(false);
  const [rowUseRegex, setRowUseRegex] = useState(false);

  const [sourceQuery, setSourceQuery] = useState('');
  const [sourceExact, setSourceExact] = useState(false);
  const [sourceRegex, setSourceRegex] = useState(false);
  const [sourceFilterLines, setSourceFilterLines] = useState(false);
  const [sourceMatchIdx, setSourceMatchIdx] = useState(0);

  // In-place editing state
  const [opError, setOpError] = useState<string | null>(null);
  const [ddlDraft, setDdlDraft] = useState('');
  const [ddlDirty, setDdlDirty] = useState(false);
  const [sourceDraft, setSourceDraft] = useState(payload.rawSourcePreview ?? '');
  const [sourceDraftDirty, setSourceDraftDirty] = useState(false);

  // Inline cell editing in Browse tab
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; colIdx: number } | null>(null);
  const [editCellVal, setEditCellVal] = useState('');
  const [editCellNull, setEditCellNull] = useState(false);

  // Modals: Insert Row, Add Column, Create Table
  const [showInsertModal, setShowInsertModal] = useState(false);
  const [insertValues, setInsertValues] = useState<Record<string, string>>({});
  const [insertNulls, setInsertNulls] = useState<Record<string, boolean>>({});

  const [showAddColModal, setShowAddColModal] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColType, setNewColType] = useState('VARCHAR(100)');
  const [newColNotNull, setNewColNotNull] = useState(false);
  const [newColDefault, setNewColDefault] = useState('');

  const [showCreateTableModal, setShowCreateTableModal] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const [newTableCols, setNewTableCols] = useState<SqliteColumnDefDto[]>([
    { name: 'id', type: 'INT', primaryKey: true, autoIncrement: true, notNull: true },
    { name: 'name', type: 'VARCHAR(150)', notNull: true },
  ]);

  useEffect(() => {
    setDump(payload);
    setSourceDraft(payload.rawSourcePreview ?? '');
    setSourceDraftDirty(false);
    setEditingCell(null);
    setOpError(null);
    setActiveTableName((prev) =>
      prev && payload.tables.some((tb) => tb.name === prev) ? prev : (payload.tables[0]?.name ?? null),
    );
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'sqlDumpUpdated') {
        setDump(msg.payload);
        setSourceDraft(msg.payload.rawSourcePreview ?? '');
        setSourceDraftDirty(false);
        setDdlDirty(false);
        setEditingCell(null);
        setOpError(msg.error ?? null);
        setActiveTableName((prev) =>
          prev && msg.payload.tables.some((tb) => tb.name === prev)
            ? prev
            : (msg.payload.tables[0]?.name ?? null),
        );
      }
    });
  }, []);

  const activeTable = useMemo(
    () => dump.tables.find((tRow) => tRow.name === activeTableName) ?? null,
    [dump.tables, activeTableName],
  );

  useEffect(() => {
    setDdlDraft(activeTable?.rawDdl ?? '');
    setDdlDirty(false);
    setEditingCell(null);
  }, [activeTable?.name, activeTable?.rawDdl]);

  const sendMutation = (mutation: SqlDumpMutation) => {
    setOpError(null);
    getVsCodeApi().postMessage({ type: 'mutateSqlDump', mutation });
  };

  const filteredTables = useMemo(
    () =>
      sidebarFilter.trim()
        ? dump.tables.filter((tb) => matchesSmartText(tb.name, sidebarFilter).matched)
        : dump.tables,
    [dump.tables, sidebarFilter],
  );

  const filteredViews = useMemo(
    () =>
      sidebarFilter.trim()
        ? dump.views.filter((v) => matchesSmartText(v.name, sidebarFilter).matched)
        : dump.views,
    [dump.views, sidebarFilter],
  );

  const { filteredSampleRows, rowFilterError } = useMemo(() => {
    if (!activeTable) {
      return {
        filteredSampleRows: [] as Array<{ row: unknown[]; idx: number }>,
        rowFilterError: undefined as string | undefined,
      };
    }
    const all = activeTable.sampleRows.map((row, idx) => ({ row, idx }));
    if (!rowQuery.trim()) return { filteredSampleRows: all, rowFilterError: undefined };
    const matcher = compileSmartMatcher(rowQuery, { matchExact: rowMatchExact, useRegex: rowUseRegex });
    if (matcher.error) return { filteredSampleRows: [], rowFilterError: matcher.error };
    const matched = all.filter(({ row }) => {
      if (rowFilterCol >= 0) {
        return matcher.test(formatCell(row[rowFilterCol]));
      }
      return matcher.test(row.map((v) => formatCell(v)).join('\x1f'));
    });
    return { filteredSampleRows: matched, rowFilterError: undefined };
  }, [activeTable, rowQuery, rowFilterCol, rowMatchExact, rowUseRegex]);

  const rawSourceText = useMemo(
    () => dump.rawSourcePreview ?? dump.tables.map((tb) => tb.rawDdl).join('\n\n'),
    [dump.rawSourcePreview, dump.tables],
  );

  const sourceSearch = useMemo(
    () => searchLinesInText(rawSourceText, sourceQuery, { matchExact: sourceExact, useRegex: sourceRegex }),
    [rawSourceText, sourceQuery, sourceExact, sourceRegex],
  );

  const tableIndexes = useMemo(
    () => dump.indexes.filter((idx) => idx.tableName.toLowerCase() === (activeTable?.name ?? '').toLowerCase()),
    [dump.indexes, activeTable],
  );

  const tableTriggers = useMemo(
    () => dump.triggers.filter((tr) => tr.tableName.toLowerCase() === (activeTable?.name ?? '').toLowerCase()),
    [dump.triggers, activeTable],
  );

  const copyTableMd = () => {
    if (!activeTable) return;
    getVsCodeApi().postMessage({
      type: 'sqliteCopyMarkdown',
      tableName: activeTable.name,
      columns: activeTable.sampleColumns,
      rows: activeTable.sampleRows,
    });
  };

  const openInsertModal = () => {
    if (!activeTable) return;
    const cols = activeTable.sampleColumns.length > 0 ? activeTable.sampleColumns : activeTable.columns.map((c) => c.name);
    const vals: Record<string, string> = {};
    const nulls: Record<string, boolean> = {};
    for (const colName of cols) {
      const def = activeTable.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
      vals[colName] = '';
      nulls[colName] = Boolean(!def?.notNull && !def?.primaryKey);
    }
    setInsertValues(vals);
    setInsertNulls(nulls);
    setShowInsertModal(true);
  };

  const submitInsertRow = () => {
    if (!activeTable) return;
    const cols = activeTable.sampleColumns.length > 0 ? activeTable.sampleColumns : activeTable.columns.map((c) => c.name);
    const values: Record<string, string | null> = {};
    for (const colName of cols) {
      values[colName] = insertNulls[colName] ? null : (insertValues[colName] ?? '');
    }
    setShowInsertModal(false);
    sendMutation({ op: 'insertRow', tableName: activeTable.name, values });
  };

  const commitInlineCell = () => {
    if (!activeTable || !editingCell) return;
    sendMutation({
      op: 'updateCell',
      tableName: activeTable.name,
      rowIndex: editingCell.rowIdx,
      colIndex: editingCell.colIdx,
      value: editCellNull ? null : editCellVal,
    });
    setEditingCell(null);
  };

  const submitAddColumn = () => {
    if (!activeTable || !newColName.trim()) return;
    sendMutation({
      op: 'addColumn',
      tableName: activeTable.name,
      column: {
        name: newColName.trim(),
        type: newColType.trim() || 'TEXT',
        notNull: newColNotNull,
        defaultValue: newColDefault.trim() || undefined,
      },
    });
    setShowAddColModal(false);
    setNewColName('');
    setNewColDefault('');
    setNewColNotNull(false);
  };

  const submitCreateTable = () => {
    const cleanName = newTableName.trim();
    const validCols = newTableCols.filter((c) => c.name.trim().length > 0);
    if (!cleanName || validCols.length === 0) return;
    sendMutation({
      op: 'createTable',
      tableName: cleanName,
      columns: validCols,
    });
    setActiveTableName(cleanName);
    setActiveTab('structure');
    setShowCreateTableModal(false);
    setNewTableName('');
  };

  const dialectLabel =
    dump.dialect === 'mysql-mariadb'
      ? 'MySQL / MariaDB'
      : dump.dialect === 'sqlite'
        ? 'SQLite'
        : dump.dialect === 'postgresql'
          ? 'PostgreSQL'
          : 'Unknown SQL';

  const erdGraph: ErdGraph = useMemo(() => {
    const tables = dump.tables.map((tRow) => {
      const fkCols = new Set<string>();
      for (const fk of tRow.foreignKeys) {
        for (const c of fk.columns) fkCols.add(c.toLowerCase());
      }
      return {
        name: tRow.name,
        type: 'table' as const,
        rowCount: tRow.totalInsertedRowsSeen,
        isWithoutRowid: tRow.withoutRowid,
        columns: tRow.columns.map((c) => ({
          name: c.name,
          type: c.type || 'ANY',
          isPk: c.primaryKey,
          isFk: fkCols.has(c.name.toLowerCase()),
          notNull: c.notNull,
        })),
      };
    });
    const edges = dump.tables.flatMap((tRow) =>
      tRow.foreignKeys.flatMap((fk, fkIdx) =>
        fk.columns.map((fromCol, colIdx) => {
          const toCol = fk.refColumns[colIdx] ?? fk.refColumns[0] ?? 'id';
          return {
            id: `${tRow.name}.${fromCol}->${fk.refTable}.${toCol}#${fkIdx}_${colIdx}`,
            fromTable: tRow.name,
            fromColumn: fromCol,
            toTable: fk.refTable,
            toColumn: toCol,
            onDelete: fk.onDelete,
            onUpdate: fk.onUpdate,
            isSelfRef: tRow.name.toLowerCase() === fk.refTable.toLowerCase(),
          };
        }),
      ),
    );
    return { tables, edges };
  }, [dump.tables]);

  return (
    <div className="ufv-db-shell">
      <aside className="ufv-db-sidebar">
        <div className="ufv-db-sidebar-head">
          <div className="ufv-db-sidebar-title">
            <span>SQL</span>
            <span className="ufv-badge">{dialectLabel}</span>
          </div>
          {canEdit && (
            <button
              type="button"
              className="ufv-btn ufv-btn-ghost"
              title={t('sqlite.createTableTitle')}
              onClick={() => setShowCreateTableModal(true)}
            >
              <Icon name="plus" />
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
          {filteredTables.map((tb) => (
            <button
              key={tb.name}
              className={`ufv-db-obj-btn ${activeTableName === tb.name ? 'ufv-db-obj-active' : ''}`}
              onClick={() => {
                setActiveTableName(tb.name);
                setRowQuery('');
                setRowFilterCol(-1);
                if (activeTab === 'overview') setActiveTab('structure');
              }}
            >
              <span className="ufv-db-obj-main">
                <span className="ufv-kind-tag ufv-kind-table">T</span>
                <span className="ufv-db-obj-name">
                  <HighlightText text={tb.name} query={sidebarFilter} />
                </span>
              </span>
              <span className="ufv-meta-muted">
                {tb.totalInsertedRowsSeen}
                {tb.sampleTruncated ? '+' : ''}
              </span>
            </button>
          ))}
          {filteredViews.map((v) => (
            <div key={v.name} className="ufv-db-obj-btn ufv-db-obj-static">
              <span className="ufv-db-obj-main">
                <span className="ufv-kind-tag ufv-kind-view">V</span>
                <span className="ufv-db-obj-name">
                  <HighlightText text={v.name} query={sidebarFilter} />
                </span>
              </span>
              <span className="ufv-meta-muted">view</span>
            </div>
          ))}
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
            {t('sqlDump.sampleRowsTab')}{activeTable ? ` (${activeTable.sampleRows.length})` : ''}
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'erd' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('erd')}
            disabled={dump.tables.length === 0}
          >
            ERD
          </button>
          <button
            type="button"
            className={`ufv-db-tab ${activeTab === 'source' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('source')}
          >
            {t('sqlDump.sourceTab')}
          </button>
        </nav>

        {opError && (
          <div className="ufv-banner">
            <span className="ufv-inline-icon">
              <Icon name="alert" />
              <span>{opError}</span>
            </span>
            <button type="button" className="ufv-btn ufv-btn-ghost" onClick={() => setOpError(null)}>
              <Icon name="close" />
            </button>
          </div>
        )}

        {activeTab === 'overview' && (
          <div className="ufv-db-scroll">
            <div className="ufv-banner ufv-banner-info">
              <span className="ufv-inline-icon">
                <Icon name="info" />
                <span>{dump.dialectNote}</span>
              </span>
            </div>

            <div className="ufv-db-stats-grid">
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.dialectEngine')}</span>
                <strong className="ufv-stat-val">{dump.serverVersion ?? dialectLabel}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.dumpTool')}</span>
                <strong className="ufv-stat-val">{dump.dumpToolVersion ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.database')}</span>
                <strong className="ufv-stat-val">{dump.databaseName ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.charsetEncoding')}</span>
                <strong className="ufv-stat-val">
                  {[dump.charset, dump.encoding].filter(Boolean).join(' / ') || '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statTablesViews')}</span>
                <strong className="ufv-stat-val">
                  {dump.tables.length} / {dump.views.length}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statIndexesTriggers')}</span>
                <strong className="ufv-stat-val">
                  {dump.indexes.length} / {dump.triggers.length}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.statementsParsed')}</span>
                <strong className="ufv-stat-val">{dump.statementCount}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.scanned')}</span>
                <strong className="ufv-stat-val">
                  {(dump.totalBytesScanned / 1024).toFixed(1)} KB
                  {dump.scanTruncated ? ' (cap)' : ''}
                </strong>
              </div>
            </div>

            {dump.tables.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <div className="ufv-db-section-head">
                  <h4>{t('sqlDump.tablesOverview')}</h4>
                  {canEdit && (
                    <button
                      type="button"
                      className="ufv-btn"
                      onClick={() => setShowCreateTableModal(true)}
                    >
                      {t('sqlDump.newTableBtn')}
                    </button>
                  )}
                </div>
                <div className="ufv-table-scroll">
                  <table className="ufv-table ufv-db-mini-table">
                    <thead>
                      <tr>
                        <th>{t('sqlDump.colTable')}</th>
                        <th>{t('sqlDump.colCols')}</th>
                        <th>{t('sqlDump.colPk')}</th>
                        <th>{t('sqlDump.colFks')}</th>
                        <th>{t('sqlDump.colEngine')}</th>
                        <th>{t('sqlDump.colInsertRows')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dump.tables.map((tRow) => (
                        <tr key={tRow.name}>
                          <td>
                            <button
                              className="ufv-link-btn"
                              onClick={() => {
                                setActiveTableName(tRow.name);
                                setActiveTab('structure');
                              }}
                            >
                              {tRow.name}
                            </button>
                          </td>
                          <td>{tRow.columns.length}</td>
                          <td>{tRow.primaryKey.join(', ') || '—'}</td>
                          <td>{tRow.foreignKeys.length}</td>
                          <td>{tRow.engine ?? '—'}</td>
                          <td>
                            {tRow.totalInsertedRowsSeen}
                            {tRow.sampleTruncated ? '+' : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'structure' && activeTable && (
          <div className="ufv-db-scroll">
            <div className="ufv-db-obj-heading">
              <span className="ufv-kind-tag ufv-kind-table">TABLE</span>
              <h3>{activeTable.name}</h3>
              {activeTable.engine && <span className="ufv-badge">{activeTable.engine}</span>}
              {activeTable.charset && <span className="ufv-badge">{activeTable.charset}</span>}
              {activeTable.withoutRowid && <span className="ufv-badge">WITHOUT ROWID</span>}
            </div>

            <div className="ufv-info-card ufv-db-section">
              <div className="ufv-db-section-head">
                <h4>{t('common.columns', { count: activeTable.columns.length })}</h4>
                {canEdit && (
                  <button
                    type="button"
                    className="ufv-btn"
                    onClick={() => setShowAddColModal(true)}
                  >
                    {t('sqlDump.addColBtn')}
                  </button>
                )}
              </div>
              <div className="ufv-table-scroll">
                <table className="ufv-table ufv-db-mini-table">
                  <thead>
                    <tr>
                      <th>{t('sqlite.colName')}</th>
                      <th>{t('sqlite.colType')}</th>
                      <th>{t('sqlite.colConstraints')}</th>
                      <th>{t('sqlite.colDefault')}</th>
                      <th>{t('sqlDump.colComment')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeTable.columns.map((c) => {
                      const isFk = activeTable.foreignKeys.some((fk) =>
                        fk.columns.some((fc) => fc.toLowerCase() === c.name.toLowerCase()),
                      );
                      return (
                        <tr key={c.name}>
                          <td>
                            <strong>{c.name}</strong>
                          </td>
                          <td>{c.type || 'ANY'}</td>
                          <td>
                            <div className="ufv-db-badges">
                              {c.primaryKey && <span className="ufv-key-pill ufv-key-pk">PK</span>}
                              {isFk && <span className="ufv-key-pill ufv-key-fk">FK</span>}
                              {c.autoIncrement && <span className="ufv-key-pill">AI</span>}
                              {c.unique && <span className="ufv-key-pill">UQ</span>}
                              {c.notNull && <span className="ufv-key-pill">NOT NULL</span>}
                            </div>
                          </td>
                          <td>{c.defaultValue ?? '—'}</td>
                          <td>{c.comment ?? '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {activeTable.foreignKeys.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('sqlDump.fkSection', { count: activeTable.foreignKeys.length })}</h4>
                <div className="ufv-table-scroll">
                  <table className="ufv-table ufv-db-mini-table">
                    <thead>
                      <tr>
                        <th>{t('sqlite.idxName')}</th>
                        <th>{t('sqlite.fkFrom')}</th>
                        <th>{t('sqlite.fkRef')}</th>
                        <th>ON DELETE</th>
                        <th>ON UPDATE</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeTable.foreignKeys.map((fk, idx) => (
                        <tr key={idx}>
                          <td>{fk.name ?? `fk_${idx + 1}`}</td>
                          <td>{fk.columns.join(', ')}</td>
                          <td>
                            {fk.refTable} ({fk.refColumns.join(', ')})
                          </td>
                          <td>{fk.onDelete ?? '—'}</td>
                          <td>{fk.onUpdate ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {tableIndexes.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('common.indexes', { count: tableIndexes.length })}</h4>
                <div className="ufv-table-scroll">
                  <table className="ufv-table ufv-db-mini-table">
                    <thead>
                      <tr>
                        <th>{t('sqlite.idxName')}</th>
                        <th>Unique</th>
                        <th>{t('sqlite.idxCols')}</th>
                        <th>{t('sqlDump.idxSource')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tableIndexes.map((idx) => (
                        <tr key={`${idx.name}_${idx.source}`}>
                          <td>{idx.name}</td>
                          <td>{idx.unique ? 'UNIQUE' : '—'}</td>
                          <td>{idx.columns.join(', ')}</td>
                          <td>{idx.source}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {tableTriggers.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('common.triggers', { count: tableTriggers.length })}</h4>
                {tableTriggers.map((tr) => (
                  <div key={tr.name} className="ufv-db-ddl-block">
                    <strong>
                      {tr.name} ({tr.timing ?? ''} {tr.event ?? ''})
                    </strong>
                    <pre className="ufv-code-pre ufv-enc-pre">{tr.rawDdl}</pre>
                  </div>
                ))}
              </div>
            )}

            <div className="ufv-info-card ufv-db-section">
              <div className="ufv-db-section-head">
                <h4>{t('common.rawDdl')}</h4>
                {canEdit && activeTable.ddlSpan && (
                  <button
                    type="button"
                    className="ufv-btn ufv-btn-primary"
                    disabled={!ddlDirty}
                    onClick={() =>
                      sendMutation({
                        op: 'updateTableDdl',
                        tableName: activeTable.name,
                        ddl: ddlDraft,
                      })
                    }
                  >
                    {t('sqlDump.applyDdl')}
                  </button>
                )}
              </div>
              {canEdit && activeTable.ddlSpan ? (
                <textarea
                  className="ufv-textarea"
                  value={ddlDraft}
                  spellCheck={false}
                  onChange={(e) => {
                    setDdlDraft(e.target.value);
                    setDdlDirty(true);
                  }}
                />
              ) : (
                <pre className="ufv-code-pre ufv-enc-pre">{activeTable.rawDdl}</pre>
              )}
            </div>
          </div>
        )}

        {activeTab === 'browse' && activeTable && (
          <div className="ufv-db-browse">
            <div className="ufv-sheet-bar">
              <SearchBar
                bindCtrlF
                query={rowQuery}
                onQueryChange={setRowQuery}
                matchExact={rowMatchExact}
                onToggleExact={() => setRowMatchExact((v) => !v)}
                useRegex={rowUseRegex}
                onToggleRegex={() => setRowUseRegex((v) => !v)}
                matchCount={rowQuery.trim() ? filteredSampleRows.length : undefined}
                error={rowFilterError}
                leading={
                  <select
                    className="ufv-select ufv-filter-col-select"
                    value={rowFilterCol}
                    onChange={(e) => setRowFilterCol(Number(e.target.value))}
                  >
                    <option value={-1}>{t('search.allCols')}</option>
                    {activeTable.sampleColumns.map((col, idx) => (
                      <option key={`${col}_${idx}`} value={idx}>
                        {col}
                      </option>
                    ))}
                  </select>
                }
              />
              {canEdit && (
                <button type="button" className="ufv-btn ufv-btn-primary" onClick={openInsertModal}>
                  {t('sqlDump.addRowBtn')}
                </button>
              )}
              <span className="ufv-meta-muted">
                {t('sqlDump.showingSample', {
                  shown: filteredSampleRows.length,
                  total: activeTable.totalInsertedRowsSeen,
                })}
                {activeTable.sampleTruncated ? t('sqlDump.sampleTruncated') : ''}
                {canEdit && activeTable.sampleRowSpans?.length ? ` · ${t('sqlDump.browseEditHint')}` : ''}
              </span>
              <span className="ufv-spacer" />
              <button className="ufv-btn" onClick={copyTableMd} disabled={activeTable.sampleRows.length === 0}>
                {t('common.copySafeMd')}
              </button>
            </div>
            <div className="ufv-table-wrap">
              <table className="ufv-table">
                <thead>
                  <tr>
                    <th className="ufv-row-num">#</th>
                    {activeTable.sampleColumns.map((col, idx) => (
                      <th key={`${col}_${idx}`} className={rowFilterCol === idx ? 'ufv-col-th-filtered' : ''}>
                        {col}
                      </th>
                    ))}
                    {canEdit && <th></th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredSampleRows.map(({ row, idx: origIdx }) => {
                    const rowSpan = activeTable.sampleRowSpans?.[origIdx];
                    return (
                      <tr key={origIdx}>
                        <td className="ufv-row-num">{origIdx + 1}</td>
                        {activeTable.sampleColumns.map((_, cIdx) => {
                          const v = row[cIdx];
                          const str = formatCell(v);
                          const isEditing =
                            canEdit && editingCell?.rowIdx === origIdx && editingCell?.colIdx === cIdx;
                          const cellEditable = Boolean(canEdit && rowSpan?.cellSpans[cIdx]);
                          return (
                            <td
                              key={cIdx}
                              onDoubleClick={() => {
                                if (!cellEditable) return;
                                setEditingCell({ rowIdx: origIdx, colIdx: cIdx });
                                setEditCellNull(v === null || v === undefined);
                                setEditCellVal(v === null || v === undefined ? '' : str);
                              }}
                            >
                              {isEditing ? (
                                <div className="ufv-inline-edit-wrap">
                                  <input
                                    className="ufv-cell-input"
                                    autoFocus
                                    disabled={editCellNull}
                                    value={editCellVal}
                                    onChange={(e) => setEditCellVal(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        commitInlineCell();
                                      } else if (e.key === 'Escape') {
                                        setEditingCell(null);
                                      }
                                    }}
                                  />
                                  <label className="ufv-null-toggle">
                                    <input
                                      type="checkbox"
                                      checked={editCellNull}
                                      onChange={(e) => setEditCellNull(e.target.checked)}
                                    />
                                    NULL
                                  </label>
                                  <button type="button" className="ufv-btn ufv-btn-primary" onClick={commitInlineCell}>
                                    <Icon name="check" />
                                  </button>
                                  <button type="button" className="ufv-btn ufv-btn-ghost" onClick={() => setEditingCell(null)}>
                                    <Icon name="close" />
                                  </button>
                                </div>
                              ) : v === null || v === undefined ? (
                                <span className="ufv-null-badge">NULL</span>
                              ) : rowQuery.trim() && (rowFilterCol < 0 || rowFilterCol === cIdx) ? (
                                <HighlightText
                                  text={str}
                                  query={rowQuery}
                                  matchExact={rowMatchExact}
                                  useRegex={rowUseRegex}
                                />
                              ) : (
                                str
                              )}
                            </td>
                          );
                        })}
                        {canEdit && (
                          <td>
                            {rowSpan && (
                              <button
                                type="button"
                                className="ufv-btn ufv-btn-ghost"
                                title={t('sqlDump.deleteRowTitle')}
                                onClick={() =>
                                  sendMutation({
                                    op: 'deleteRow',
                                    tableName: activeTable.name,
                                    rowIndex: origIdx,
                                  })
                                }
                              >
                                <Icon name="trash" />
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {filteredSampleRows.length === 0 && (
                    <tr>
                      <td colSpan={activeTable.sampleColumns.length + (canEdit ? 2 : 1)} className="ufv-meta-muted">
                        {rowQuery.trim()
                          ? t('sheet.filterNoMatches', { query: rowQuery.trim() })
                          : t('sqlDump.noInserts')}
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
            <ErdDesigner
              graph={erdGraph}
              onSelectTable={(name) => {
                setActiveTableName(name);
                setActiveTab('structure');
              }}
            />
          </div>
        )}

        {activeTab === 'source' && (
          <div className="ufv-db-browse">
            <div className="ufv-sheet-bar">
              {canEdit ? (
                <>
                  <span className="ufv-meta-muted">{t('sqlDump.sourceEditHint')}</span>
                  <span className="ufv-spacer" />
                  <button
                    type="button"
                    className="ufv-btn ufv-btn-primary"
                    disabled={!sourceDraftDirty}
                    onClick={() => sendMutation({ op: 'replaceSource', content: sourceDraft })}
                  >
                    {t('sqlDump.applySource')}
                  </button>
                </>
              ) : (
                <SearchBar
                  bindCtrlF
                  query={sourceQuery}
                  onQueryChange={(q) => {
                    setSourceQuery(q);
                    setSourceMatchIdx(0);
                  }}
                  matchExact={sourceExact}
                  onToggleExact={() => setSourceExact((v) => !v)}
                  useRegex={sourceRegex}
                  onToggleRegex={() => setSourceRegex((v) => !v)}
                  matchCount={sourceQuery.trim() ? sourceSearch.matchingLineIndices.length : undefined}
                  activeMatch={
                    sourceSearch.matchingLineIndices.length > 0
                      ? sourceMatchIdx % sourceSearch.matchingLineIndices.length
                      : undefined
                  }
                  onPrev={() =>
                    setSourceMatchIdx((i) =>
                      sourceSearch.matchingLineIndices.length > 0
                        ? (i - 1 + sourceSearch.matchingLineIndices.length) % sourceSearch.matchingLineIndices.length
                        : 0,
                    )
                  }
                  onNext={() =>
                    setSourceMatchIdx((i) =>
                      sourceSearch.matchingLineIndices.length > 0
                        ? (i + 1) % sourceSearch.matchingLineIndices.length
                        : 0,
                    )
                  }
                  error={sourceSearch.error}
                  trailing={
                    <button
                      type="button"
                      className={`ufv-btn ufv-btn-ghost ${sourceFilterLines ? 'ufv-btn-active' : ''}`}
                      title={t('search.filterLinesTitle')}
                      onClick={() => setSourceFilterLines((v) => !v)}
                    >
                      {t('search.filterLinesBtn')}
                    </button>
                  }
                />
              )}
            </div>
            {canEdit ? (
              <textarea
                className="ufv-textarea-full"
                value={sourceDraft}
                spellCheck={false}
                onChange={(e) => {
                  const next = e.target.value;
                  setSourceDraft(next);
                  setSourceDraftDirty(true);
                  getVsCodeApi().postMessage({ type: 'updateTextContent', content: next });
                }}
              />
            ) : (
              <div className="ufv-db-scroll">
                {sourceQuery.trim() ? (
                  <div className="ufv-line-list">
                    {(sourceFilterLines
                      ? sourceSearch.matchingLineIndices
                      : sourceSearch.lines.map((_, idx) => idx)
                    ).map((lineIdx) => {
                      const activeLine =
                        sourceSearch.matchingLineIndices.length > 0
                          ? sourceSearch.matchingLineIndices[sourceMatchIdx % sourceSearch.matchingLineIndices.length]
                          : -1;
                      return (
                        <div key={lineIdx} className="ufv-line-row">
                          <span className="ufv-line-num">{lineIdx + 1}</span>
                          <span className="ufv-line-text">
                            <HighlightText
                              text={sourceSearch.lines[lineIdx]}
                              query={sourceQuery}
                              matchExact={sourceExact}
                              useRegex={sourceRegex}
                              activeMatchIndex={lineIdx === activeLine ? 0 : -1}
                            />
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <pre className="ufv-code-pre ufv-enc-pre">{rawSourceText}</pre>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {showInsertModal && activeTable && (
        <div className="ufv-modal-backdrop" onClick={() => setShowInsertModal(false)}>
          <div className="ufv-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('sqlite.insertModalTitle', { table: activeTable.name })}</h3>
            <div className="ufv-form-grid">
              {(activeTable.sampleColumns.length > 0
                ? activeTable.sampleColumns
                : activeTable.columns.map((c) => c.name)
              ).map((colName) => {
                const colDef = activeTable.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
                return (
                  <div key={colName} className="ufv-form-row">
                    <div className="ufv-form-label">
                      <strong>{colName}</strong>
                      <span className="ufv-meta-muted">
                        {colDef?.type || 'TEXT'}
                        {colDef?.primaryKey ? ' · PK' : ''}
                        {colDef?.notNull ? ' · NOT NULL' : ''}
                      </span>
                    </div>
                    <div className="ufv-form-control">
                      <input
                        className="ufv-input ufv-grow"
                        disabled={Boolean(insertNulls[colName])}
                        value={insertValues[colName] ?? ''}
                        placeholder={colDef?.defaultValue ?? ''}
                        onChange={(e) => setInsertValues((prev) => ({ ...prev, [colName]: e.target.value }))}
                      />
                      <label className="ufv-null-toggle">
                        <input
                          type="checkbox"
                          checked={Boolean(insertNulls[colName])}
                          onChange={(e) => setInsertNulls((prev) => ({ ...prev, [colName]: e.target.checked }))}
                        />
                        NULL
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="ufv-modal-actions">
              <button type="button" className="ufv-btn" onClick={() => setShowInsertModal(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="ufv-btn ufv-btn-primary" onClick={submitInsertRow}>
                {t('sqlite.insertSubmitBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddColModal && activeTable && (
        <div className="ufv-modal-backdrop" onClick={() => setShowAddColModal(false)}>
          <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('sqlite.addColModalTitle', { table: activeTable.name })}</h3>
            <div className="ufv-form-grid">
              <input
                className="ufv-input"
                placeholder={t('sqlite.newColPlaceholder')}
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
              />
              <input
                className="ufv-input"
                placeholder="VARCHAR(100) / INT / TEXT"
                value={newColType}
                onChange={(e) => setNewColType(e.target.value)}
              />
              <input
                className="ufv-input"
                placeholder={t('sqlite.defaultOptionalPlaceholder')}
                value={newColDefault}
                onChange={(e) => setNewColDefault(e.target.value)}
              />
              <label className="ufv-null-toggle">
                <input
                  type="checkbox"
                  checked={newColNotNull}
                  onChange={(e) => setNewColNotNull(e.target.checked)}
                />
                NOT NULL
              </label>
            </div>
            <div className="ufv-modal-actions">
              <button type="button" className="ufv-btn" onClick={() => setShowAddColModal(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="ufv-btn ufv-btn-primary"
                disabled={!newColName.trim()}
                onClick={submitAddColumn}
              >
                {t('sqlite.addColSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showCreateTableModal && (
        <div className="ufv-modal-backdrop" onClick={() => setShowCreateTableModal(false)}>
          <div className="ufv-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="ufv-modal-title">{t('sqlite.createTableTitle')}</h3>
            <div className="ufv-form-grid">
              <input
                className="ufv-input"
                placeholder={t('sqlite.tableNamePlaceholder')}
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
              />
              <div className="ufv-col-draft-list">
                {newTableCols.map((c, idx) => (
                  <div key={idx} className="ufv-col-draft-row">
                    <input
                      className="ufv-input"
                      placeholder={t('sqlite.colNamePlaceholder')}
                      value={c.name}
                      onChange={(e) =>
                        setNewTableCols((prev) => prev.map((it, i) => (i === idx ? { ...it, name: e.target.value } : it)))
                      }
                    />
                    <input
                      className="ufv-input"
                      value={c.type ?? 'TEXT'}
                      onChange={(e) =>
                        setNewTableCols((prev) => prev.map((it, i) => (i === idx ? { ...it, type: e.target.value } : it)))
                      }
                    />
                    <label className="ufv-null-toggle">
                      <input
                        type="checkbox"
                        checked={Boolean(c.primaryKey)}
                        onChange={(e) =>
                          setNewTableCols((prev) => prev.map((it, i) => (i === idx ? { ...it, primaryKey: e.target.checked } : it)))
                        }
                      />
                      PK
                    </label>
                    <label className="ufv-null-toggle">
                      <input
                        type="checkbox"
                        checked={Boolean(c.notNull)}
                        onChange={(e) =>
                          setNewTableCols((prev) => prev.map((it, i) => (i === idx ? { ...it, notNull: e.target.checked } : it)))
                        }
                      />
                      NN
                    </label>
                    <button
                      type="button"
                      className="ufv-btn ufv-btn-ghost"
                      disabled={newTableCols.length <= 1}
                      onClick={() => setNewTableCols((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="ufv-btn"
                onClick={() => setNewTableCols((prev) => [...prev, { name: '', type: 'VARCHAR(100)' }])}
              >
                {t('sqlite.addColDraftBtn')}
              </button>
            </div>
            <div className="ufv-modal-actions">
              <button type="button" className="ufv-btn" onClick={() => setShowCreateTableModal(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="ufv-btn ufv-btn-primary"
                disabled={!newTableName.trim() || !newTableCols.some((c) => c.name.trim())}
                onClick={submitCreateTable}
              >
                {t('sqlite.createTableSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
