// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  SpreadsheetCell,
  SpreadsheetMergeRange,
  SpreadsheetMutation,
  SpreadsheetPayload,
  SpreadsheetSheetSummary,
} from '../../core/protocol';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: SpreadsheetPayload;
  canEdit: boolean;
}

const PAGE_SIZE = 200;

export default function SpreadsheetViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [sheets, setSheets] = useState<SpreadsheetSheetSummary[]>(payload.sheets);
  const [activeSheet, setActiveSheet] = useState(payload.activeSheetIndex);
  const [rows, setRows] = useState<SpreadsheetCell[][]>(payload.rows);
  const [rowIndices, setRowIndices] = useState<number[] | undefined>(payload.rowIndices);
  const [merges, setMerges] = useState<SpreadsheetMergeRange[] | undefined>(payload.merges);
  const [startRow, setStartRow] = useState(payload.startRow);
  const [totalRows, setTotalRows] = useState(payload.totalRows);
  const [filteredRows, setFilteredRows] = useState<number | undefined>(payload.filteredRows);

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState(false);
  const [formulaInput, setFormulaInput] = useState('');
  const [wrapText, setWrapText] = useState(false);
  const [colWidths, setColWidths] = useState<Record<number, number>>({});
  const [showReplace, setShowReplace] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');

  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const resizeRef = useRef<{ col: number; startX: number; startW: number } | null>(null);
  const filterTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setSheets(payload.sheets);
    setActiveSheet(payload.activeSheetIndex);
    setRows(payload.rows);
    setRowIndices(payload.rowIndices);
    setMerges(payload.merges);
    setStartRow(payload.startRow);
    setTotalRows(payload.totalRows);
    setFilteredRows(payload.filteredRows);
    setSelected({ row: 0, col: 0 });
    setEditing(false);
    setQuery('');
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'spreadsheetPage') {
        if (msg.sheets) setSheets(msg.sheets);
        setActiveSheet(msg.sheetIndex);
        setStartRow(msg.startRow);
        setRows(msg.rows);
        setRowIndices(msg.rowIndices);
        setMerges(msg.merges);
        setTotalRows(msg.totalRows);
        setFilteredRows(msg.filteredRows);
      }
    });
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      const next = Math.max(56, Math.min(640, Math.round(r.startW + (e.clientX - r.startX))));
      setColWidths((prev) => ({ ...prev, [r.col]: next }));
    };
    const onUp = () => {
      resizeRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const displayedRows = useMemo(
    () => rows.map((r, idx) => ({ r, absRow: rowIndices ? (rowIndices[idx] ?? startRow + idx) : startRow + idx })),
    [rows, rowIndices, startRow],
  );

  const selectedEntry = useMemo(
    () => displayedRows.find((d) => d.absRow === selected.row),
    [displayedRows, selected.row],
  );
  const currentCell = selectedEntry?.r[selected.col];

  useEffect(() => {
    if (!editing) {
      setFormulaInput(currentCell?.formula ? `=${currentCell.formula}` : currentCell?.value ?? '');
    }
  }, [selected.row, selected.col, currentCell?.value, currentCell?.formula, editing]);

  const requestPage = (sheetIdx: number, nextStart: number, nextFilter = query) => {
    setEditing(false);
    getVsCodeApi().postMessage({
      type: 'requestSpreadsheetPage',
      requestId: `${sheetIdx}-${nextStart}-${Date.now()}`,
      sheetIndex: sheetIdx,
      startRow: nextStart,
      rowCount: PAGE_SIZE,
      filterQuery: nextFilter.trim() || undefined,
    });
  };

  const handleFilterChange = (val: string) => {
    setQuery(val);
    if (filterTimerRef.current !== null) window.clearTimeout(filterTimerRef.current);
    filterTimerRef.current = window.setTimeout(() => {
      requestPage(activeSheet, 0, val);
    }, 120);
  };

  const mutate = (mutation: SpreadsheetMutation) => {
    if (!canEdit && mutation.op !== 'recalculate') return;
    getVsCodeApi().postMessage({
      type: 'mutateSpreadsheet',
      mutation,
      viewStartRow: startRow,
      pageSize: PAGE_SIZE,
    });
  };

  const commitCellEdit = (raw: string) => {
    setEditing(false);
    const prev = currentCell?.formula ? `=${currentCell.formula}` : currentCell?.value ?? '';
    if (raw === prev) return;
    mutate({
      op: 'setCell',
      sheetIndex: activeSheet,
      row: selected.row,
      col: selected.col,
      value: raw,
    });
  };

  const sheetSummary = sheets[activeSheet];
  const colCount = Math.max(1, sheetSummary?.colCount ?? 1);

  // Merge lookup maps (disabled when filtering rows out of order)
  const { mergeOriginMap, mergeHiddenSet } = useMemo(() => {
    const origins = new Map<string, { rowSpan: number; colSpan: number }>();
    const hidden = new Set<string>();
    if (!merges || query.trim()) return { mergeOriginMap: origins, mergeHiddenSet: hidden };
    const pageEnd = startRow + rows.length - 1;
    for (const m of merges) {
      if (m.eRow < startRow || m.sRow > pageEnd) continue;
      const clampedEndRow = Math.min(m.eRow, pageEnd);
      const clampedStartRow = Math.max(m.sRow, startRow);
      origins.set(`${clampedStartRow}:${m.sCol}`, {
        rowSpan: clampedEndRow - clampedStartRow + 1,
        colSpan: m.eCol - m.sCol + 1,
      });
      for (let r = clampedStartRow; r <= clampedEndRow; r++) {
        for (let c = m.sCol; c <= m.eCol; c++) {
          if (r === clampedStartRow && c === m.sCol) continue;
          hidden.add(`${r}:${c}`);
        }
      }
    }
    return { mergeOriginMap: origins, mergeHiddenSet: hidden };
  }, [merges, query, startRow, rows.length]);

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing || displayedRows.length === 0) return;
    const curPos = Math.max(0, displayedRows.findIndex((d) => d.absRow === selected.row));

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const val = currentCell?.value ?? '';
      if (val) {
        e.preventDefault();
        getVsCodeApi().postMessage({ type: 'copyPlainText', text: val, label: `${colIndexToLetter(selected.col)}${selected.row + 1}` });
      }
      return;
    }

    if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      const next = displayedRows[Math.min(displayedRows.length - 1, curPos + 1)];
      if (next) setSelected({ row: next.absRow, col: selected.col });
    } else if (e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey)) {
      e.preventDefault();
      const prev = displayedRows[Math.max(0, curPos - 1)];
      if (prev) setSelected({ row: prev.absRow, col: selected.col });
    } else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      setSelected({ row: selected.row, col: Math.min(colCount - 1, selected.col + 1) });
    } else if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      setSelected({ row: selected.row, col: Math.max(0, selected.col - 1) });
    } else if (e.key === 'F2' && canEdit) {
      e.preventDefault();
      setFormulaInput(currentCell?.formula ? `=${currentCell.formula}` : currentCell?.value ?? '');
      setEditing(true);
    }
  };

  const effectiveTotal = filteredRows !== undefined ? filteredRows : totalRows;

  return (
    <div className="ufv-sheet-root">
      <div className="ufv-formula-bar">
        <span className="ufv-cell-ref">
          {colIndexToLetter(selected.col)}
          {selected.row + 1}
        </span>
        <span className="ufv-fx">fx</span>
        <input
          className="ufv-input ufv-formula-input"
          readOnly={!canEdit}
          value={formulaInput}
          placeholder={canEdit ? t('sheet.formulaPlaceholderEdit') : t('sheet.formulaPlaceholderView')}
          onChange={(e) => {
            setEditing(true);
            setFormulaInput(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitCellEdit(formulaInput);
            if (e.key === 'Escape') setEditing(false);
          }}
          onBlur={() => {
            if (editing) commitCellEdit(formulaInput);
          }}
        />

        <span className="ufv-divider" />

        <input
          className="ufv-input ufv-search-input"
          placeholder={t('sheet.filterPlaceholder')}
          value={query}
          onChange={(e) => handleFilterChange(e.target.value)}
        />

        <button
          className={`ufv-btn ufv-btn-ghost ${wrapText ? 'ufv-btn-active' : ''}`}
          title={t('sheet.wrapTitle')}
          onClick={() => setWrapText((w) => !w)}
        >
          {t('sheet.wrapBtn')}
        </button>

        <button
          className="ufv-btn ufv-btn-ghost"
          title={t('sheet.recalcTitle')}
          onClick={() => mutate({ op: 'recalculate', sheetIndex: activeSheet })}
        >
          {t('sheet.recalcBtn')}
        </button>

        {canEdit && (
          <>
            <span className="ufv-divider" />
            <button
              className="ufv-btn ufv-btn-ghost"
              title={t('sheet.insertRowTitle')}
              onClick={() => mutate({ op: 'insertRow', sheetIndex: activeSheet, atRow: selected.row + 1 })}
            >
              {t('sheet.insertRowBtn')}
            </button>
            <button
              className="ufv-btn ufv-btn-ghost ufv-btn-danger"
              title={t('sheet.deleteRowTitle')}
              onClick={() => mutate({ op: 'deleteRow', sheetIndex: activeSheet, atRow: selected.row })}
            >
              {t('sheet.deleteRowBtn')}
            </button>
            <button
              className="ufv-btn ufv-btn-ghost"
              title={t('sheet.insertColTitle')}
              onClick={() => mutate({ op: 'insertCol', sheetIndex: activeSheet, atCol: selected.col + 1 })}
            >
              {t('sheet.insertColBtn')}
            </button>
            <button
              className="ufv-btn ufv-btn-ghost ufv-btn-danger"
              title={t('sheet.deleteColTitle')}
              onClick={() => mutate({ op: 'deleteCol', sheetIndex: activeSheet, atCol: selected.col })}
            >
              {t('sheet.deleteColBtn')}
            </button>
            <span className="ufv-divider" />
            <button
              className="ufv-btn ufv-btn-ghost"
              title={t('sheet.sortAscTitle')}
              onClick={() => mutate({ op: 'sortCol', sheetIndex: activeSheet, col: selected.col, asc: true })}
            >
              ↑ A–Z
            </button>
            <button
              className="ufv-btn ufv-btn-ghost"
              title={t('sheet.sortDescTitle')}
              onClick={() => mutate({ op: 'sortCol', sheetIndex: activeSheet, col: selected.col, asc: false })}
            >
              ↓ Z–A
            </button>
            <button
              className={`ufv-btn ufv-btn-ghost ${showReplace ? 'ufv-btn-active' : ''}`}
              title={t('sheet.replaceTitle')}
              onClick={() => setShowReplace((v) => !v)}
            >
              {t('sheet.replaceBtn')}
            </button>
          </>
        )}
      </div>

      {showReplace && canEdit && (
        <div className="ufv-sheet-bar">
          <input
            className="ufv-input"
            placeholder={t('sheet.findPlaceholder')}
            value={findText}
            onChange={(e) => setFindText(e.target.value)}
          />
          <input
            className="ufv-input"
            placeholder={t('sheet.replacePlaceholder')}
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
          />
          <button
            className="ufv-btn ufv-btn-primary"
            onClick={() => {
              if (findText) {
                mutate({ op: 'replaceAll', sheetIndex: activeSheet, find: findText, replace: replaceText });
              }
            }}
          >
            {t('sheet.replaceAllBtn')}
          </button>
          <button className="ufv-btn ufv-btn-ghost" onClick={() => setShowReplace(false)}>
            {t('common.close')}
          </button>
        </div>
      )}

      <div
        ref={tableWrapRef}
        className="ufv-table-wrap"
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
      >
        <table className={`ufv-table ${wrapText ? 'ufv-table-wrap-text' : ''}`}>
          <colgroup>
            <col width={44} />
            {Array.from({ length: colCount }, (_, c) => (
              <col key={c} width={colWidths[c]} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="ufv-row-num">#</th>
              {Array.from({ length: colCount }, (_, c) => (
                <th key={c} className="ufv-col-th">
                  <span>{colIndexToLetter(c)}</span>
                  <span
                    className="ufv-col-resizer"
                    title={t('sheet.colResizeTitle')}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setColWidths((prev) => {
                        const next = { ...prev };
                        delete next[c];
                        return next;
                      });
                    }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      const th = e.currentTarget.parentElement;
                      const startW = colWidths[c] ?? th?.getBoundingClientRect().width ?? 140;
                      resizeRef.current = { col: c, startX: e.clientX, startW };
                    }}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayedRows.map(({ r, absRow }) => (
              <tr key={absRow} className={absRow === 0 ? 'ufv-row-header' : ''}>
                <td className="ufv-row-num">{absRow + 1}</td>
                {Array.from({ length: colCount }, (_, c) => {
                  const key = `${absRow}:${c}`;
                  if (mergeHiddenSet.has(key)) return null;
                  const span = mergeOriginMap.get(key);
                  const cell = r[c];
                  const isSel = selected.row === absRow && selected.col === c;
                  const isNum = cell?.type === 'number';
                  const isFormula = Boolean(cell?.formula);
                  return (
                    <td
                      key={c}
                      rowSpan={span?.rowSpan}
                      colSpan={span?.colSpan}
                      className={`${isSel ? 'ufv-cell-selected' : ''} ${isNum ? 'ufv-cell-num' : ''} ${isFormula ? 'ufv-cell-formula' : ''}`}
                      title={cell?.formula ? `=${cell.formula} → ${cell.value}` : cell?.value ?? ''}
                      onClick={() => {
                        setSelected({ row: absRow, col: c });
                        setEditing(false);
                        tableWrapRef.current?.focus({ preventScroll: true });
                      }}
                      onDoubleClick={() => {
                        if (!canEdit) return;
                        setSelected({ row: absRow, col: c });
                        setFormulaInput(cell?.formula ? `=${cell.formula}` : cell?.value ?? '');
                        setEditing(true);
                      }}
                    >
                      {isSel && editing && canEdit ? (
                        <input
                          className="ufv-cell-editor"
                          autoFocus
                          value={formulaInput}
                          onChange={(e) => setFormulaInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitCellEdit(formulaInput);
                            if (e.key === 'Escape') setEditing(false);
                          }}
                          onBlur={() => commitCellEdit(formulaInput)}
                        />
                      ) : (
                        cell?.value ?? ''
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <footer className="ufv-sheet-footer">
        <div className="ufv-sheet-tabs">
          {canEdit && (
            <button
              className="ufv-btn ufv-btn-ghost"
              title={t('sheet.addSheetTitle')}
              onClick={() => {
                const name = window.prompt(t('sheet.addSheetPrompt'), `Sheet ${sheets.length + 1}`);
                if (name) mutate({ op: 'addSheet', name });
              }}
            >
              +
            </button>
          )}
          {sheets.map((s, idx) => (
            <button
              key={`${s.name}-${idx}`}
              className={`ufv-sheet-tab ${idx === activeSheet ? 'ufv-sheet-tab-active' : ''}`}
              onClick={() => {
                setQuery('');
                requestPage(idx, 0, '');
              }}
              onDoubleClick={() => {
                if (!canEdit) return;
                const name = window.prompt(t('sheet.renameSheetPrompt'), s.name);
                if (name) mutate({ op: 'renameSheet', sheetIndex: idx, name });
              }}
              title={canEdit ? t('sheet.renameSheetTitle') : s.name}
            >
              <span>{s.name}</span>
              <span className="ufv-meta-muted">{s.rowCount}</span>
            </button>
          ))}
          {canEdit && sheets.length > 1 && (
            <button
              className="ufv-btn ufv-btn-ghost ufv-btn-danger"
              title={t('sheet.deleteSheetTitle')}
              onClick={() => {
                if (window.confirm(t('sheet.deleteSheetConfirm', { name: sheetSummary?.name ?? '' }))) {
                  mutate({ op: 'deleteSheet', sheetIndex: activeSheet });
                }
              }}
            >
              ×
            </button>
          )}
        </div>

        <div className="ufv-sheet-pager">
          <span className="ufv-meta-muted">
            {filteredRows !== undefined
              ? t('sheet.matchedRows', { filtered: filteredRows, total: totalRows })
              : t('sheet.rowRange', {
                  start: effectiveTotal === 0 ? 0 : startRow + 1,
                  end: Math.min(effectiveTotal, startRow + rows.length),
                  total: effectiveTotal,
                })}
          </span>
          <button
            className="ufv-btn ufv-btn-ghost"
            disabled={startRow <= 0}
            title={t('sheet.prevPageTitle', { size: PAGE_SIZE })}
            onClick={() => requestPage(activeSheet, Math.max(0, startRow - PAGE_SIZE))}
          >
            ‹
          </button>
          <button
            className="ufv-btn ufv-btn-ghost"
            disabled={startRow + PAGE_SIZE >= effectiveTotal}
            title={t('sheet.nextPageTitle', { size: PAGE_SIZE })}
            onClick={() => requestPage(activeSheet, startRow + PAGE_SIZE)}
          >
            ›
          </button>
        </div>
      </footer>
    </div>
  );
}

function colIndexToLetter(idx: number): string {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
