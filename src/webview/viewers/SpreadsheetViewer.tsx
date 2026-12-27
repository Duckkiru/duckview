// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'react';
import type {
  SpreadsheetCell,
  SpreadsheetMutation,
  SpreadsheetPayload,
  SpreadsheetSheetSummary,
} from '../../core/protocol';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: SpreadsheetPayload;
  canEdit: boolean;
}

const PAGE_SIZE = 200;

export default function SpreadsheetViewer({ payload, canEdit }: Props) {
  const [sheets, setSheets] = useState<SpreadsheetSheetSummary[]>(payload.sheets);
  const [activeSheet, setActiveSheet] = useState(payload.activeSheetIndex);
  const [rows, setRows] = useState<SpreadsheetCell[][]>(payload.rows);
  const [startRow, setStartRow] = useState(payload.startRow);
  const [totalRows, setTotalRows] = useState(payload.totalRows);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState(false);
  const [formulaInput, setFormulaInput] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');

  useEffect(() => {
    setSheets(payload.sheets);
    setActiveSheet(payload.activeSheetIndex);
    setRows(payload.rows);
    setStartRow(payload.startRow);
    setTotalRows(payload.totalRows);
    setSelected({ row: 0, col: 0 });
    setEditing(false);
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'spreadsheetPage') {
        if (msg.sheets) setSheets(msg.sheets);
        setActiveSheet(msg.sheetIndex);
        setStartRow(msg.startRow);
        setRows(msg.rows);
        setTotalRows(msg.totalRows);
      }
    });
  }, []);

  const currentLocalRow = selected.row - startRow;
  const currentCell =
    currentLocalRow >= 0 && currentLocalRow < rows.length ? rows[currentLocalRow]?.[selected.col] : undefined;

  useEffect(() => {
    if (!editing) {
      setFormulaInput(currentCell?.formula ? `=${currentCell.formula}` : currentCell?.value ?? '');
    }
  }, [selected.row, selected.col, currentCell?.value, currentCell?.formula, editing]);

  const requestPage = (sheetIdx: number, nextStart: number) => {
    setEditing(false);
    getVsCodeApi().postMessage({
      type: 'requestSpreadsheetPage',
      requestId: `${sheetIdx}-${nextStart}-${Date.now()}`,
      sheetIndex: sheetIdx,
      startRow: nextStart,
      rowCount: PAGE_SIZE,
    });
  };

  const mutate = (mutation: SpreadsheetMutation) => {
    if (!canEdit) return;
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
  const q = query.trim().toLowerCase();
  const visibleRows = q
    ? rows
        .map((r, idx) => ({ r, absRow: startRow + idx }))
        .filter(({ r }) =>
          r.some((c) => c.value.toLowerCase().includes(q) || (c.formula?.toLowerCase().includes(q) ?? false)),
        )
    : rows.map((r, idx) => ({ r, absRow: startRow + idx }));

  return (
    <div className="ufv-sheet-root">
      {/* Compact single-line Formula + Action Bar */}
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
          placeholder={canEdit ? 'Giá trị ô hoặc =CÔNG_THỨC (Enter để lưu)' : 'Read-only'}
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
          placeholder="Lọc nhanh…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {canEdit && (
          <>
            <span className="ufv-divider" />
            <button
              className="ufv-btn ufv-btn-ghost"
              title="Chèn dòng bên dưới"
              onClick={() => mutate({ op: 'insertRow', sheetIndex: activeSheet, atRow: selected.row + 1 })}
            >
              +Dòng
            </button>
            <button
              className="ufv-btn ufv-btn-ghost ufv-btn-danger"
              title="Xóa dòng đang chọn"
              onClick={() => mutate({ op: 'deleteRow', sheetIndex: activeSheet, atRow: selected.row })}
            >
              −Dòng
            </button>
            <button
              className="ufv-btn ufv-btn-ghost"
              title="Chèn cột bên phải"
              onClick={() => mutate({ op: 'insertCol', sheetIndex: activeSheet, atCol: selected.col + 1 })}
            >
              +Cột
            </button>
            <button
              className="ufv-btn ufv-btn-ghost ufv-btn-danger"
              title="Xóa cột đang chọn"
              onClick={() => mutate({ op: 'deleteCol', sheetIndex: activeSheet, atCol: selected.col })}
            >
              −Cột
            </button>
            <span className="ufv-divider" />
            <button
              className="ufv-btn ufv-btn-ghost"
              title="Sắp xếp tăng dần A–Z"
              onClick={() => mutate({ op: 'sortCol', sheetIndex: activeSheet, col: selected.col, asc: true })}
            >
              ↑ A–Z
            </button>
            <button
              className="ufv-btn ufv-btn-ghost"
              title="Sắp xếp giảm dần Z–A"
              onClick={() => mutate({ op: 'sortCol', sheetIndex: activeSheet, col: selected.col, asc: false })}
            >
              ↓ Z–A
            </button>
            <button
              className={`ufv-btn ufv-btn-ghost ${showReplace ? 'ufv-btn-active' : ''}`}
              title="Tìm & Thay thế"
              onClick={() => setShowReplace((v) => !v)}
            >
              Thay thế
            </button>
          </>
        )}
      </div>

      {showReplace && canEdit && (
        <div className="ufv-sheet-bar">
          <input
            className="ufv-input"
            placeholder="Tìm…"
            value={findText}
            onChange={(e) => setFindText(e.target.value)}
          />
          <input
            className="ufv-input"
            placeholder="Thay bằng…"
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
            Thay tất cả
          </button>
          <button className="ufv-btn ufv-btn-ghost" onClick={() => setShowReplace(false)}>
            Đóng
          </button>
        </div>
      )}

      {/* Full-height sleek data grid */}
      <div className="ufv-table-wrap">
        <table className="ufv-table">
          <thead>
            <tr>
              <th className="ufv-row-num">#</th>
              {Array.from({ length: colCount }, (_, c) => (
                <th key={c}>{colIndexToLetter(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(({ r, absRow }) => (
              <tr key={absRow} className={absRow === 0 ? 'ufv-row-header' : ''}>
                <td className="ufv-row-num">{absRow + 1}</td>
                {Array.from({ length: colCount }, (_, c) => {
                  const cell = r[c];
                  const isSel = selected.row === absRow && selected.col === c;
                  const isNum = cell?.type === 'number';
                  return (
                    <td
                      key={c}
                      className={`${isSel ? 'ufv-cell-selected' : ''} ${isNum ? 'ufv-cell-num' : ''}`}
                      title={cell?.formula ? `Formula: =${cell.formula}` : cell?.value ?? ''}
                      onClick={() => {
                        setSelected({ row: absRow, col: c });
                        setEditing(false);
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

      {/* Bottom Excel-style Sheet Tab Bar + Compact Pagination */}
      <footer className="ufv-sheet-footer">
        <div className="ufv-sheet-tabs">
          {canEdit && (
            <button
              className="ufv-btn ufv-btn-ghost"
              title="Thêm sheet mới"
              onClick={() => {
                const name = window.prompt('Tên sheet mới:', `Sheet ${sheets.length + 1}`);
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
              onClick={() => requestPage(idx, 0)}
              onDoubleClick={() => {
                if (!canEdit) return;
                const name = window.prompt('Đổi tên sheet:', s.name);
                if (name) mutate({ op: 'renameSheet', sheetIndex: idx, name });
              }}
              title={canEdit ? 'Double-click để đổi tên sheet' : s.name}
            >
              <span>{s.name}</span>
              <span className="ufv-meta-muted">{s.rowCount}</span>
            </button>
          ))}
          {canEdit && sheets.length > 1 && (
            <button
              className="ufv-btn ufv-btn-ghost ufv-btn-danger"
              title="Xóa sheet hiện tại"
              onClick={() => {
                if (window.confirm(`Xóa sheet "${sheetSummary?.name}"?`)) {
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
            {totalRows === 0 ? 0 : startRow + 1}–{Math.min(totalRows, startRow + rows.length)} / {totalRows} dòng
          </span>
          <button
            className="ufv-btn ufv-btn-ghost"
            disabled={startRow <= 0}
            title={`Trang trước (${PAGE_SIZE} dòng)`}
            onClick={() => requestPage(activeSheet, Math.max(0, startRow - PAGE_SIZE))}
          >
            ‹
          </button>
          <button
            className="ufv-btn ufv-btn-ghost"
            disabled={startRow + PAGE_SIZE >= totalRows}
            title={`Trang sau (${PAGE_SIZE} dòng)`}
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
