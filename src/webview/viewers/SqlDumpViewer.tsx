// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useMemo, useState } from 'react';
import type { SqlDumpPayload } from '../../core/protocol';
import { compileSmartMatcher, matchesSmartText, searchLinesInText } from '../../core/textSearch';
import { HighlightText } from '../components/HighlightText';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi } from '../vscodeApi';
import ErdDesigner from './ErdDesigner';
import type { ErdGraph } from './erdLayout';

interface Props {
  payload: SqlDumpPayload;
  onOpenText?: () => void;
}

type DumpTab = 'overview' | 'structure' | 'browse' | 'erd' | 'source';

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

export default function SqlDumpViewer({ payload, onOpenText }: Props) {
  const { t } = useI18n();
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

  const activeTable = useMemo(
    () => payload.tables.find((tRow) => tRow.name === activeTableName) ?? null,
    [payload.tables, activeTableName],
  );

  const filteredTables = useMemo(
    () =>
      sidebarFilter.trim()
        ? payload.tables.filter((tb) => matchesSmartText(tb.name, sidebarFilter).matched)
        : payload.tables,
    [payload.tables, sidebarFilter],
  );

  const filteredViews = useMemo(
    () =>
      sidebarFilter.trim()
        ? payload.views.filter((v) => matchesSmartText(v.name, sidebarFilter).matched)
        : payload.views,
    [payload.views, sidebarFilter],
  );

  const { filteredSampleRows, rowFilterError } = useMemo(() => {
    if (!activeTable) return { filteredSampleRows: [] as Array<{ row: unknown[]; idx: number }>, rowFilterError: undefined as string | undefined };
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
    () => payload.rawSourcePreview ?? payload.tables.map((tb) => tb.rawDdl).join('\n\n'),
    [payload.rawSourcePreview, payload.tables],
  );

  const sourceSearch = useMemo(
    () => searchLinesInText(rawSourceText, sourceQuery, { matchExact: sourceExact, useRegex: sourceRegex }),
    [rawSourceText, sourceQuery, sourceExact, sourceRegex],
  );

  const tableIndexes = useMemo(
    () => payload.indexes.filter((idx) => idx.tableName.toLowerCase() === (activeTable?.name ?? '').toLowerCase()),
    [payload.indexes, activeTable],
  );

  const tableTriggers = useMemo(
    () => payload.triggers.filter((tr) => tr.tableName.toLowerCase() === (activeTable?.name ?? '').toLowerCase()),
    [payload.triggers, activeTable],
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

  const dialectLabel =
    payload.dialect === 'mysql-mariadb'
      ? 'MySQL / MariaDB'
      : payload.dialect === 'sqlite'
        ? 'SQLite'
        : payload.dialect === 'postgresql'
          ? 'PostgreSQL'
          : 'Unknown SQL';

  const erdGraph: ErdGraph = useMemo(() => {
    const tables = payload.tables.map((t) => {
      const fkCols = new Set<string>();
      for (const fk of t.foreignKeys) {
        for (const c of fk.columns) fkCols.add(c.toLowerCase());
      }
      return {
        name: t.name,
        type: 'table' as const,
        rowCount: t.totalInsertedRowsSeen,
        isWithoutRowid: t.withoutRowid,
        columns: t.columns.map((c) => ({
          name: c.name,
          type: c.type || 'ANY',
          isPk: c.primaryKey,
          isFk: fkCols.has(c.name.toLowerCase()),
          notNull: c.notNull,
        })),
      };
    });
    const edges = payload.tables.flatMap((t) =>
      t.foreignKeys.flatMap((fk, fkIdx) =>
        fk.columns.map((fromCol, colIdx) => {
          const toCol = fk.refColumns[colIdx] ?? fk.refColumns[0] ?? 'id';
          return {
            id: `${t.name}.${fromCol}->${fk.refTable}.${toCol}#${fkIdx}_${colIdx}`,
            fromTable: t.name,
            fromColumn: fromCol,
            toTable: fk.refTable,
            toColumn: toCol,
            onDelete: fk.onDelete,
            onUpdate: fk.onUpdate,
            isSelfRef: t.name.toLowerCase() === fk.refTable.toLowerCase(),
          };
        }),
      ),
    );
    return { tables, edges };
  }, [payload.tables]);

  return (
    <div className="ufv-db-shell">
      <aside className="ufv-db-sidebar">
        <div className="ufv-db-sidebar-head">
          <div className="ufv-db-sidebar-title">
            <span>SQL Dump</span>
            <span className="ufv-badge">{dialectLabel}</span>
          </div>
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
            disabled={payload.tables.length === 0}
          >
            ERD
          </button>
          <button
            className={`ufv-db-tab ${activeTab === 'source' ? 'ufv-db-tab-active' : ''}`}
            onClick={() => setActiveTab('source')}
          >
            {t('sqlDump.sourceTab')}
          </button>
          <span className="ufv-spacer" />
          {onOpenText && (
            <button className="ufv-btn" onClick={onOpenText}>
              {t('sqlDump.editAsText')}
            </button>
          )}
        </nav>

        {activeTab === 'overview' && (
          <div className="ufv-db-scroll">
            <div className="ufv-banner ufv-banner-info">
              <span>ℹ {payload.dialectNote}</span>
            </div>

            <div className="ufv-db-stats-grid">
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.dialectEngine')}</span>
                <strong className="ufv-stat-val">{payload.serverVersion ?? dialectLabel}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.dumpTool')}</span>
                <strong className="ufv-stat-val">{payload.dumpToolVersion ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.database')}</span>
                <strong className="ufv-stat-val">{payload.databaseName ?? '—'}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.charsetEncoding')}</span>
                <strong className="ufv-stat-val">
                  {[payload.charset, payload.encoding].filter(Boolean).join(' / ') || '—'}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statTablesViews')}</span>
                <strong className="ufv-stat-val">
                  {payload.tables.length} / {payload.views.length}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlite.statIndexesTriggers')}</span>
                <strong className="ufv-stat-val">
                  {payload.indexes.length} / {payload.triggers.length}
                </strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.statementsParsed')}</span>
                <strong className="ufv-stat-val">{payload.statementCount}</strong>
              </div>
              <div className="ufv-stat-card">
                <span className="ufv-stat-label">{t('sqlDump.scanned')}</span>
                <strong className="ufv-stat-val">
                  {(payload.totalBytesScanned / 1024).toFixed(1)} KB
                  {payload.scanTruncated ? ' (cap)' : ''}
                </strong>
              </div>
            </div>

            {payload.tables.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('sqlDump.tablesOverview')}</h4>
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
                    {payload.tables.map((tRow) => (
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
              <h4>{t('common.columns', { count: activeTable.columns.length })}</h4>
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
                    const isFk = activeTable.foreignKeys.some((fk) => fk.columns.includes(c.name));
                    return (
                      <tr key={c.name}>
                        <td>
                          <strong>{c.name}</strong>
                        </td>
                        <td>{c.type || 'ANY'}</td>
                        <td className="ufv-db-badges">
                          {c.primaryKey && <span className="ufv-key-pill ufv-key-pk">PK</span>}
                          {isFk && <span className="ufv-key-pill ufv-key-fk">FK</span>}
                          {c.unique && <span className="ufv-key-pill">UQ</span>}
                          {c.autoIncrement && <span className="ufv-key-pill">AI</span>}
                          {c.notNull && <span className="ufv-key-pill">NOT NULL</span>}
                        </td>
                        <td>{c.defaultValue ?? '—'}</td>
                        <td>{c.comment ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {activeTable.foreignKeys.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('sqlDump.fkSection', { count: activeTable.foreignKeys.length })}</h4>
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
                    {activeTable.foreignKeys.map((fk, i) => (
                      <tr key={i}>
                        <td>{fk.name ?? '—'}</td>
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
            )}

            {tableIndexes.length > 0 && (
              <div className="ufv-info-card ufv-db-section">
                <h4>{t('common.indexes', { count: tableIndexes.length })}</h4>
                <table className="ufv-table ufv-db-mini-table">
                  <thead>
                    <tr>
                      <th>{t('sqlite.idxName')}</th>
                      <th>{t('sqlite.idxUnique')}</th>
                      <th>{t('sqlite.idxCols')}</th>
                      <th>{t('sqlDump.idxSource')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tableIndexes.map((idx, i) => (
                      <tr key={`${idx.name}_${i}`}>
                        <td>{idx.name}</td>
                        <td>{idx.unique ? 'UNIQUE' : '—'}</td>
                        <td>{idx.columns.join(', ')}</td>
                        <td>{idx.source}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
              <h4>{t('common.rawDdl')}</h4>
              <pre className="ufv-code-pre ufv-enc-pre">{activeTable.rawDdl}</pre>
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
              <span className="ufv-meta-muted">
                {t('sqlDump.showingSample', {
                  shown: filteredSampleRows.length,
                  total: activeTable.totalInsertedRowsSeen,
                })}
                {activeTable.sampleTruncated ? t('sqlDump.sampleTruncated') : ''}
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
                  </tr>
                </thead>
                <tbody>
                  {filteredSampleRows.map(({ row, idx: origIdx }) => (
                    <tr key={origIdx}>
                      <td className="ufv-row-num">{origIdx + 1}</td>
                      {activeTable.sampleColumns.map((_, cIdx) => {
                        const v = row[cIdx];
                        const str = formatCell(v);
                        return (
                          <td key={cIdx}>
                            {v === null || v === undefined ? (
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
                    </tr>
                  ))}
                  {filteredSampleRows.length === 0 && (
                    <tr>
                      <td colSpan={activeTable.sampleColumns.length + 1} className="ufv-meta-muted">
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
            </div>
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
          </div>
        )}
      </main>
    </div>
  );
}
