// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from 'react';
import type {
  SpreadsheetCell,
  SpreadsheetFilterOptions,
  SpreadsheetMergeRange,
  SpreadsheetMutation,
  SpreadsheetPayload,
  SpreadsheetSheetSummary,
} from '../../core/protocol';
import {
  extractHighlightTerms,
  findHighlightRanges,
  parseLooseNumber,
} from '../../core/spreadsheetSearch';
import { DialogModal, useDialogModal } from '../components/DialogModal';
import { Icon } from '../components/Icons';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: SpreadsheetPayload;
  canEdit: boolean;
}

type OpenMenuId = 'edit' | 'data' | 'view' | 'filterOpts' | null;

const PAGE_SIZE = 200;

function renderHighlightedText(
  text: string,
  terms: string[],
  matchExact: boolean,
  regex: RegExp | null,
) {
  if (!text || (!regex && terms.length === 0)) return text;
  const ranges = findHighlightRanges(text, terms, matchExact, regex);
  if (ranges.length === 0) return text;

  const nodes: Array<string | ReactElement> = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const [s, e] = ranges[i];
    if (s > cursor) nodes.push(text.slice(cursor, s));
    nodes.push(
      <mark key={`${s}-${e}-${i}`} className="ufv-hl">
        {text.slice(s, e)}
      </mark>,
    );
    cursor = e;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/**
 * Parses clipboard TSV text (from Microsoft Excel / Google Sheets / plain text) into a 2D grid.
 */
export function parseClipboardGrid(raw: string): string[][] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trimmedTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (!trimmedTrailing) return [];
  return trimmedTrailing.split('\n').map((line) => line.split('\t'));
}

function formatStatNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
}

export default function SpreadsheetViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [sheets, setSheets] = useState<SpreadsheetSheetSummary[]>(payload.sheets);
  const [activeSheet, setActiveSheet] = useState(payload.activeSheetIndex);
  const [rows, setRows] = useState<SpreadsheetCell[][]>(payload.rows);
  const [rowIndices, setRowIndices] = useState<number[] | undefined>(payload.rowIndices);
  const [headerRow, setHeaderRow] = useState<SpreadsheetCell[] | undefined>(
    payload.headerRow ?? (payload.startRow === 0 ? payload.rows[0] : undefined),
  );
  const [merges, setMerges] = useState<SpreadsheetMergeRange[] | undefined>(payload.merges);
  const [startRow, setStartRow] = useState(payload.startRow);
  const [totalRows, setTotalRows] = useState(payload.totalRows);
  const [filteredRows, setFilteredRows] = useState<number | undefined>(payload.filteredRows);
  const [filterError, setFilterError] = useState<string | undefined>(payload.filterError);

  const [query, setQuery] = useState('');
  const [filterCol, setFilterCol] = useState<number>(-1);
  const [keepHeader, setKeepHeader] = useState(true);
  const [matchExact, setMatchExact] = useState(false);
  const [useRegex, setUseRegex] = useState(false);

  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [anchor, setAnchor] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editing, setEditing] = useState(false);
  const [formulaInput, setFormulaInput] = useState('');

  // Excel / Google Sheets view preferences
  const [freezeTopRow, setFreezeTopRow] = useState(true);
  const [wrapText, setWrapText] = useState(false);
  const [showFormulas, setShowFormulas] = useState(false);
  const [colWidths, setColWidths] = useState<Record<number, number>>({});

  // Menus & overlays
  const [openMenu, setOpenMenu] = useState<OpenMenuId>(null);
  const [openColMenu, setOpenColMenu] = useState<number | null>(null);
  const [contextCell, setContextCell] = useState<{ row: number; col: number } | null>(null);
  const [showReplace, setShowReplace] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const { dialog, setDialog, closeDialog } = useDialogModal();

  const ribbonRef = useRef<HTMLDivElement | null>(null);
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const resizeRef = useRef<{ col: number; startX: number; startW: number } | null>(null);
  const draggingRangeRef = useRef(false);
  const filterTimerRef = useRef<number | null>(null);
  const latestReqIdRef = useRef<string | null>(null);

  useEffect(() => {
    setSheets(payload.sheets);
    setActiveSheet(payload.activeSheetIndex);
    setRows(payload.rows);
    setRowIndices(payload.rowIndices);
    setHeaderRow(payload.headerRow ?? (payload.startRow === 0 ? payload.rows[0] : undefined));
    setMerges(payload.merges);
    setStartRow(payload.startRow);
    setTotalRows(payload.totalRows);
    setFilteredRows(payload.filteredRows);
    setFilterError(payload.filterError);
    setSelected({ row: 0, col: 0 });
    setAnchor({ row: 0, col: 0 });
    setEditing(false);
    setQuery('');
    setFilterCol(-1);
    setOpenMenu(null);
    setOpenColMenu(null);
    setContextCell(null);
    latestReqIdRef.current = null;
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'spreadsheetPage') {
        const isSyncPush =
          msg.requestId === 'mut' ||
          msg.requestId === 'undo' ||
          msg.requestId === 'redo' ||
          msg.requestId === 'recalc' ||
          msg.requestId === 'sync';
        if (!isSyncPush && latestReqIdRef.current && msg.requestId !== latestReqIdRef.current) {
          return;
        }
        if (msg.sheets) setSheets(msg.sheets);
        setActiveSheet(msg.sheetIndex);
        setStartRow(msg.startRow);
        setRows(msg.rows);
        setRowIndices(msg.rowIndices);
        if (msg.headerRow) {
          setHeaderRow(msg.headerRow);
        } else if (msg.startRow === 0 && msg.filteredRows === undefined) {
          setHeaderRow(msg.rows[0]);
        }
        setMerges(msg.merges);
        setTotalRows(msg.totalRows);
        setFilteredRows(msg.filteredRows);
        setFilterError(msg.filterError);
      }
    });
  }, []);

  const closeAllMenus = useCallback(() => {
    setOpenMenu(null);
    setOpenColMenu(null);
    setContextCell(null);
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
      draggingRangeRef.current = false;
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (!target.closest('.ufv-menu-wrap') && !target.closest('.ufv-col-dropdown') && !target.closest('.ufv-ctx-menu')) {
        closeAllMenus();
      }
    };
    const onGlobalKey = (e: KeyboardEvent) => {
      const lower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && lower === 'f') {
        e.preventDefault();
        closeAllMenus();
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'h' && canEdit) {
        e.preventDefault();
        closeAllMenus();
        setShowReplace((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '`') {
        e.preventDefault();
        setShowFormulas((v) => !v);
      } else if (e.key === 'F9') {
        e.preventDefault();
        getVsCodeApi().postMessage({
          type: 'mutateSpreadsheet',
          mutation: { op: 'recalculate', sheetIndex: activeSheet },
          viewStartRow: startRow,
          pageSize: PAGE_SIZE,
        });
      } else if (e.key === 'Escape') {
        closeAllMenus();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onGlobalKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onGlobalKey);
      if (filterTimerRef.current !== null) window.clearTimeout(filterTimerRef.current);
    };
  }, [activeSheet, canEdit, closeAllMenus, startRow]);

  const currentFilterOptions = useMemo<SpreadsheetFilterOptions>(
    () => ({
      columnIndex: filterCol >= 0 ? filterCol : undefined,
      keepHeader,
      matchExact,
      useRegex,
    }),
    [filterCol, keepHeader, matchExact, useRegex],
  );

  const requestPage = useCallback(
    (
      sheetIdx: number,
      nextStart: number,
      nextFilter = query,
      nextOpts: SpreadsheetFilterOptions = currentFilterOptions,
    ) => {
      setEditing(false);
      const reqId = `sp-${sheetIdx}-${nextStart}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      latestReqIdRef.current = reqId;
      getVsCodeApi().postMessage({
        type: 'requestSpreadsheetPage',
        requestId: reqId,
        sheetIndex: sheetIdx,
        startRow: nextStart,
        rowCount: PAGE_SIZE,
        filterQuery: nextFilter.trim() || undefined,
        filterOptions: nextFilter.trim() ? nextOpts : undefined,
      });
    },
    [currentFilterOptions, query],
  );

  const triggerFilterNow = useCallback(
    (
      nextQuery: string,
      nextOpts: SpreadsheetFilterOptions = currentFilterOptions,
      debounceMs = 0,
    ) => {
      if (filterTimerRef.current !== null) {
        window.clearTimeout(filterTimerRef.current);
        filterTimerRef.current = null;
      }
      if (debounceMs > 0) {
        filterTimerRef.current = window.setTimeout(() => {
          requestPage(activeSheet, 0, nextQuery, nextOpts);
        }, debounceMs);
      } else {
        requestPage(activeSheet, 0, nextQuery, nextOpts);
      }
    },
    [activeSheet, currentFilterOptions, requestPage],
  );

  const handleFilterChange = (val: string) => {
    setQuery(val);
    triggerFilterNow(val, currentFilterOptions, val.trim() ? 100 : 0);
  };

  const clearFilter = () => {
    setQuery('');
    setFilterCol(-1);
    setFilterError(undefined);
    triggerFilterNow('', { columnIndex: undefined, keepHeader, matchExact, useRegex }, 0);
  };

  const mutate = useCallback(
    (mutation: SpreadsheetMutation) => {
      if (!canEdit && mutation.op !== 'recalculate') return;
      getVsCodeApi().postMessage({
        type: 'mutateSpreadsheet',
        mutation,
        viewStartRow: startRow,
        pageSize: PAGE_SIZE,
        filterQuery: query.trim() || undefined,
        filterOptions: query.trim() ? currentFilterOptions : undefined,
      });
    },
    [canEdit, currentFilterOptions, query, startRow],
  );

  const isFiltering = query.trim().length > 0;
  const showPinnedHeader = Boolean(isFiltering && keepHeader && headerRow);

  const displayedRows = useMemo(() => {
    const dataEntries = rows.map((r, idx) => ({
      r,
      absRow: rowIndices ? (rowIndices[idx] ?? startRow + idx) : startRow + idx,
      isPinnedHeader: false,
    }));
    if (showPinnedHeader && headerRow && dataEntries[0]?.absRow !== 0) {
      return [{ r: headerRow, absRow: 0, isPinnedHeader: true }, ...dataEntries];
    }
    return dataEntries;
  }, [rows, rowIndices, startRow, showPinnedHeader, headerRow]);

  const rowMap = useMemo(() => {
    const m = new Map<number, SpreadsheetCell[]>();
    for (const d of displayedRows) m.set(d.absRow, d.r);
    return m;
  }, [displayedRows]);

  const currentCell = rowMap.get(selected.row)?.[selected.col];

  useEffect(() => {
    if (!editing) {
      setFormulaInput(currentCell?.formula ? `=${currentCell.formula}` : currentCell?.value ?? '');
    }
  }, [selected.row, selected.col, currentCell?.value, currentCell?.formula, editing]);

  const selRange = useMemo(() => {
    const minRow = Math.min(anchor.row, selected.row);
    const maxRow = Math.max(anchor.row, selected.row);
    const minCol = Math.min(anchor.col, selected.col);
    const maxCol = Math.max(anchor.col, selected.col);
    const isMulti = minRow !== maxRow || minCol !== maxCol;
    return { minRow, maxRow, minCol, maxCol, isMulti };
  }, [anchor.col, anchor.row, selected.col, selected.row]);

  const rangeRefLabel = useMemo(() => {
    const startRef = `${colIndexToLetter(selRange.minCol)}${selRange.minRow + 1}`;
    if (!selRange.isMulti) return startRef;
    return `${startRef}:${colIndexToLetter(selRange.maxCol)}${selRange.maxRow + 1}`;
  }, [selRange]);

  // Live Microsoft Excel status bar aggregates (Count / Sum / Avg / Min / Max)
  const selectionStats = useMemo(() => {
    if (!selRange.isMulti) return null;
    let nonEmpty = 0;
    let numCount = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;

    for (const d of displayedRows) {
      if (d.absRow < selRange.minRow || d.absRow > selRange.maxRow) continue;
      for (let c = selRange.minCol; c <= selRange.maxCol; c++) {
        const val = d.r[c]?.value ?? '';
        if (val.trim() === '') continue;
        nonEmpty++;
        const n = parseLooseNumber(val);
        if (Number.isFinite(n)) {
          numCount++;
          sum += n;
          if (n < min) min = n;
          if (n > max) max = n;
        }
      }
    }

    if (nonEmpty === 0) return null;
    return {
      nonEmpty,
      numCount,
      sum,
      avg: numCount > 0 ? sum / numCount : 0,
      min,
      max,
    };
  }, [displayedRows, selRange]);

  const sheetSummary = sheets[activeSheet];
  const colCount = Math.max(1, sheetSummary?.colCount ?? 1);

  const selectSingle = (row: number, col: number) => {
    setSelected({ row, col });
    setAnchor({ row, col });
    setEditing(false);
  };

  const commitCellEdit = (raw: string, move?: 'down' | 'up' | 'right' | 'left') => {
    setEditing(false);
    const prev = currentCell?.formula ? `=${currentCell.formula}` : currentCell?.value ?? '';
    if (raw !== prev) {
      mutate({
        op: 'setCell',
        sheetIndex: activeSheet,
        row: selected.row,
        col: selected.col,
        value: raw,
      });
    }
    if (move && displayedRows.length > 0) {
      const curPos = Math.max(0, displayedRows.findIndex((d) => d.absRow === selected.row));
      if (move === 'down') {
        const next = displayedRows[Math.min(displayedRows.length - 1, curPos + 1)];
        if (next) selectSingle(next.absRow, selected.col);
      } else if (move === 'up') {
        const prevRow = displayedRows[Math.max(0, curPos - 1)];
        if (prevRow) selectSingle(prevRow.absRow, selected.col);
      } else if (move === 'right') {
        selectSingle(selected.row, Math.min(colCount - 1, selected.col + 1));
      } else if (move === 'left') {
        selectSingle(selected.row, Math.max(0, selected.col - 1));
      }
      tableWrapRef.current?.focus({ preventScroll: true });
    }
  };

  const copySelectionTsv = useCallback(() => {
    const lines: string[] = [];
    for (const d of displayedRows) {
      if (d.absRow < selRange.minRow || d.absRow > selRange.maxRow) continue;
      const vals: string[] = [];
      for (let c = selRange.minCol; c <= selRange.maxCol; c++) {
        const cell = d.r[c];
        const raw = showFormulas && cell?.formula ? `=${cell.formula}` : cell?.value ?? '';
        vals.push(raw.replace(/\t/g, ' ').replace(/\r?\n/g, ' '));
      }
      lines.push(vals.join('\t'));
    }
    if (lines.length === 0) return;
    getVsCodeApi().postMessage({
      type: 'copyPlainText',
      text: lines.join('\n'),
      label: rangeRefLabel,
    });
  }, [displayedRows, rangeRefLabel, selRange, showFormulas]);

  const applyPasteText = useCallback(
    (rawText: string) => {
      if (!canEdit || !rawText) return;
      const grid = parseClipboardGrid(rawText);
      if (grid.length === 0) return;
      const cells: Array<{ row: number; col: number; value: string }> = [];
      for (let dr = 0; dr < grid.length; dr++) {
        for (let dc = 0; dc < grid[dr].length; dc++) {
          cells.push({
            row: selRange.minRow + dr,
            col: selRange.minCol + dc,
            value: grid[dr][dc],
          });
        }
      }
      if (cells.length === 1) {
        mutate({
          op: 'setCell',
          sheetIndex: activeSheet,
          row: cells[0].row,
          col: cells[0].col,
          value: cells[0].value,
        });
      } else if (cells.length > 1) {
        mutate({ op: 'setRange', sheetIndex: activeSheet, cells });
      }
    },
    [activeSheet, canEdit, mutate, selRange.minCol, selRange.minRow],
  );

  const pasteFromClipboardApi = useCallback(async () => {
    if (!canEdit) return;
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) applyPasteText(txt);
    } catch {
      // Clipboard API may be blocked until Ctrl+V paste event fires
      tableWrapRef.current?.focus({ preventScroll: true });
    }
  }, [applyPasteText, canEdit]);

  const clearSelectedCells = useCallback(() => {
    if (!canEdit) return;
    const cells: Array<{ row: number; col: number; value: string }> = [];
    for (const d of displayedRows) {
      if (d.absRow < selRange.minRow || d.absRow > selRange.maxRow) continue;
      for (let c = selRange.minCol; c <= selRange.maxCol; c++) {
        if ((d.r[c]?.value ?? '') !== '' || d.r[c]?.formula) {
          cells.push({ row: d.absRow, col: c, value: '' });
        }
      }
    }
    if (cells.length === 0) return;
    if (cells.length === 1) {
      mutate({ op: 'setCell', sheetIndex: activeSheet, row: cells[0].row, col: cells[0].col, value: '' });
    } else {
      mutate({ op: 'setRange', sheetIndex: activeSheet, cells });
    }
  }, [activeSheet, canEdit, displayedRows, mutate, selRange]);

  const computeAutoFitWidth = useCallback(
    (colIdx: number): number => {
      let maxChars = colIndexToLetter(colIdx).length + 3;
      const sampleLimit = Math.min(displayedRows.length, 200);
      for (let i = 0; i < sampleLimit; i++) {
        const val = displayedRows[i].r[colIdx]?.value ?? '';
        const firstLine = val.split(/\r?\n/)[0] ?? '';
        if (firstLine.length > maxChars) maxChars = firstLine.length;
      }
      return Math.max(76, Math.min(380, Math.round(maxChars * 7.6 + 26)));
    },
    [displayedRows],
  );

  const autoFitColumn = useCallback(
    (colIdx: number) => {
      setColWidths((prev) => ({ ...prev, [colIdx]: computeAutoFitWidth(colIdx) }));
    },
    [computeAutoFitWidth],
  );

  const autoFitAllColumns = useCallback(() => {
    const next: Record<number, number> = {};
    for (let c = 0; c < Math.min(colCount, 100); c++) {
      next[c] = computeAutoFitWidth(c);
    }
    setColWidths(next);
  }, [colCount, computeAutoFitWidth]);

  const filterByCellValue = useCallback(
    (colIdx: number, val: string) => {
      const trimmed = val.trim();
      const q = trimmed ? `"${trimmed.replace(/"/g, '')}"` : 'is:empty';
      setFilterCol(colIdx);
      setQuery(q);
      triggerFilterNow(
        q,
        { columnIndex: colIdx, keepHeader, matchExact, useRegex: false },
        0,
      );
      setUseRegex(false);
    },
    [keepHeader, matchExact, triggerFilterNow],
  );

  const columnOptions = useMemo(() => {
    const list: Array<{ idx: number; label: string }> = [];
    for (let c = 0; c < Math.min(colCount, 100); c++) {
      const letter = colIndexToLetter(c);
      const headerName = (headerRow?.[c]?.value ?? '').trim();
      const shortName = headerName.length > 18 ? `${headerName.slice(0, 17)}…` : headerName;
      list.push({ idx: c, label: shortName ? `${letter} · ${shortName}` : letter });
    }
    return list;
  }, [colCount, headerRow]);

  const { highlightTerms, highlightRegex } = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed || filterError) {
      return { highlightTerms: [] as string[], highlightRegex: null as RegExp | null };
    }
    if (useRegex) {
      if (trimmed.length > 200) return { highlightTerms: [] as string[], highlightRegex: null };
      try {
        return {
          highlightTerms: [] as string[],
          highlightRegex: new RegExp(trimmed, matchExact ? 'g' : 'gi'),
        };
      } catch {
        return { highlightTerms: [] as string[], highlightRegex: null };
      }
    }
    return {
      highlightTerms: extractHighlightTerms(trimmed, matchExact),
      highlightRegex: null as RegExp | null,
    };
  }, [query, matchExact, useRegex, filterError]);

  const { mergeOriginMap, mergeHiddenSet } = useMemo(() => {
    const origins = new Map<string, { rowSpan: number; colSpan: number }>();
    const hidden = new Set<string>();
    if (!merges || isFiltering) return { mergeOriginMap: origins, mergeHiddenSet: hidden };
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
  }, [merges, isFiltering, startRow, rows.length]);

  const handleGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (editing || displayedRows.length === 0) return;
    const curPos = Math.max(0, displayedRows.findIndex((d) => d.absRow === selected.row));

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      copySelectionTsv();
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit) {
      e.preventDefault();
      clearSelectedCells();
      return;
    }

    const extend = e.shiftKey;
    const moveTo = (nextRow: number, nextCol: number) => {
      setSelected({ row: nextRow, col: nextCol });
      if (!extend) setAnchor({ row: nextRow, col: nextCol });
    };

    if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      const next = displayedRows[Math.min(displayedRows.length - 1, curPos + 1)];
      if (next) moveTo(next.absRow, selected.col);
    } else if (e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey)) {
      e.preventDefault();
      const prev = displayedRows[Math.max(0, curPos - 1)];
      if (prev) moveTo(prev.absRow, selected.col);
    } else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      moveTo(selected.row, Math.min(colCount - 1, selected.col + 1));
    } else if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      moveTo(selected.row, Math.max(0, selected.col - 1));
    } else if (e.key === 'F2' && canEdit) {
      e.preventDefault();
      setFormulaInput(currentCell?.formula ? `=${currentCell.formula}` : currentCell?.value ?? '');
      setEditing(true);
    } else if (
      canEdit &&
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      // Direct typing starts editing immediately like Microsoft Excel
      e.preventDefault();
      setFormulaInput(e.key);
      setEditing(true);
    }
  };

  const handleGridPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (editing || !canEdit) return;
    const text = e.clipboardData?.getData('text/plain');
    if (text) {
      e.preventDefault();
      applyPasteText(text);
    }
  };

  const handleCellContextMenu = (e: ReactMouseEvent<HTMLTableCellElement>, absRow: number, c: number) => {
    e.preventDefault();
    setOpenMenu(null);
    setOpenColMenu(null);
    const insideRange =
      absRow >= selRange.minRow &&
      absRow <= selRange.maxRow &&
      c >= selRange.minCol &&
      c <= selRange.maxCol;
    if (!insideRange) {
      selectSingle(absRow, c);
    }
    setContextCell({ row: absRow, col: c });
  };

  const effectiveTotal = filteredRows !== undefined ? filteredRows : totalRows;
  const activeColLetter = colIndexToLetter(selected.col);

  return (
    <div className="ufv-sheet-root">
      {/* Row 1: Compact Google Sheets–style Menu Bar + Unified Flexible Search Box */}
      <div className="ufv-sheet-ribbon" ref={ribbonRef}>
        <div className="ufv-ribbon-menus">
          {/* Edit menu */}
          <div className="ufv-menu-wrap">
            <button
              type="button"
              className={`ufv-menu-trigger ${openMenu === 'edit' ? 'ufv-menu-trigger-open' : ''}`}
              aria-expanded={openMenu === 'edit'}
              onClick={() => {
                setOpenColMenu(null);
                setContextCell(null);
                setOpenMenu((m) => (m === 'edit' ? null : 'edit'));
              }}
            >
              <span>{t('sheet.menuEdit')}</span>
              <span className="ufv-caret">▾</span>
            </button>
            {openMenu === 'edit' && (
              <div className="ufv-dropdown">
                {!canEdit && (
                  <div className="ufv-dropdown-hint">{t('sheet.editModeRequiredHint')}</div>
                )}
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  onClick={() => {
                    closeAllMenus();
                    copySelectionTsv();
                  }}
                >
                  <span>{t('sheet.copySelection')}</span>
                  <span className="ufv-dropdown-kbd">Ctrl+C</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    void pasteFromClipboardApi();
                  }}
                >
                  <span>{t('sheet.pasteHere')}</span>
                  <span className="ufv-dropdown-kbd">Ctrl+V</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    clearSelectedCells();
                  }}
                >
                  <span>{t('sheet.clearCells')}</span>
                  <span className="ufv-dropdown-kbd">Del</span>
                </button>
                <div className="ufv-dropdown-sep" />
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'insertRow', sheetIndex: activeSheet, atRow: selected.row });
                  }}
                >
                  <span>{t('sheet.insertRowAbove')}</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'insertRow', sheetIndex: activeSheet, atRow: selected.row + 1 });
                  }}
                >
                  <span>{t('sheet.insertRowBelow')}</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item ufv-dropdown-danger"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'deleteRow', sheetIndex: activeSheet, atRow: selected.row });
                  }}
                >
                  <span>{t('sheet.deleteRowTitle')}</span>
                </button>
                <div className="ufv-dropdown-sep" />
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'insertCol', sheetIndex: activeSheet, atCol: selected.col });
                  }}
                >
                  <span>{t('sheet.insertColLeft')}</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'insertCol', sheetIndex: activeSheet, atCol: selected.col + 1 });
                  }}
                >
                  <span>{t('sheet.insertColRight')}</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item ufv-dropdown-danger"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'deleteCol', sheetIndex: activeSheet, atCol: selected.col });
                  }}
                >
                  <span>{t('sheet.deleteColTitle')}</span>
                </button>
                <div className="ufv-dropdown-sep" />
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    setShowReplace((v) => !v);
                  }}
                >
                  <span>{t('sheet.replaceTitle')}</span>
                  <span className="ufv-dropdown-kbd">Ctrl+H</span>
                </button>
              </div>
            )}
          </div>

          {/* Data menu */}
          <div className="ufv-menu-wrap">
            <button
              type="button"
              className={`ufv-menu-trigger ${openMenu === 'data' ? 'ufv-menu-trigger-open' : ''}`}
              aria-expanded={openMenu === 'data'}
              onClick={() => {
                setOpenColMenu(null);
                setContextCell(null);
                setOpenMenu((m) => (m === 'data' ? null : 'data'));
              }}
            >
              <span>{t('sheet.menuData')}</span>
              <span className="ufv-caret">▾</span>
            </button>
            {openMenu === 'data' && (
              <div className="ufv-dropdown">
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'sortCol', sheetIndex: activeSheet, col: selected.col, asc: true });
                  }}
                >
                  <span>↑ {t('sheet.sortAscTitle')} ({activeColLetter})</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  disabled={!canEdit}
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'sortCol', sheetIndex: activeSheet, col: selected.col, asc: false });
                  }}
                >
                  <span>↓ {t('sheet.sortDescTitle')} ({activeColLetter})</span>
                </button>
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  onClick={() => {
                    closeAllMenus();
                    filterByCellValue(selected.col, currentCell?.value ?? '');
                  }}
                >
                  <span>{t('sheet.filterByCell')}</span>
                </button>
                {isFiltering && !filterError && (filteredRows ?? rows.length) > 0 && (
                  <button
                    type="button"
                    className="ufv-dropdown-item"
                    onClick={() => {
                      closeAllMenus();
                      getVsCodeApi().postMessage({
                        type: 'copyFilteredSpreadsheet',
                        sheetIndex: activeSheet,
                        filterQuery: query.trim(),
                        filterOptions: currentFilterOptions,
                      });
                    }}
                  >
                    <span className="ufv-inline-icon">
                      <Icon name="copy" />
                      <span>{t('sheet.filterCopyBtn')}</span>
                    </span>
                  </button>
                )}
                <div className="ufv-dropdown-sep" />
                <label className="ufv-dropdown-check">
                  <input
                    type="checkbox"
                    checked={keepHeader}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setKeepHeader(next);
                      if (query.trim()) {
                        triggerFilterNow(query, { ...currentFilterOptions, keepHeader: next });
                      }
                    }}
                  />
                  <span>{t('sheet.keepHeaderOpt')}</span>
                </label>
                <div className="ufv-dropdown-sep" />
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  onClick={() => {
                    closeAllMenus();
                    mutate({ op: 'recalculate', sheetIndex: activeSheet });
                  }}
                >
                  <span>{t('sheet.recalcTitle')}</span>
                  <span className="ufv-dropdown-kbd">F9</span>
                </button>
              </div>
            )}
          </div>

          {/* View menu */}
          <div className="ufv-menu-wrap">
            <button
              type="button"
              className={`ufv-menu-trigger ${openMenu === 'view' ? 'ufv-menu-trigger-open' : ''}`}
              aria-expanded={openMenu === 'view'}
              onClick={() => {
                setOpenColMenu(null);
                setContextCell(null);
                setOpenMenu((m) => (m === 'view' ? null : 'view'));
              }}
            >
              <span>{t('sheet.menuView')}</span>
              <span className="ufv-caret">▾</span>
            </button>
            {openMenu === 'view' && (
              <div className="ufv-dropdown">
                <label className="ufv-dropdown-check">
                  <input
                    type="checkbox"
                    checked={freezeTopRow}
                    onChange={(e) => setFreezeTopRow(e.target.checked)}
                  />
                  <span>{t('sheet.freezeTopRow')}</span>
                </label>
                <label className="ufv-dropdown-check">
                  <input
                    type="checkbox"
                    checked={wrapText}
                    onChange={(e) => setWrapText(e.target.checked)}
                  />
                  <span>{t('sheet.wrapTitle')}</span>
                </label>
                <label className="ufv-dropdown-check">
                  <input
                    type="checkbox"
                    checked={showFormulas}
                    onChange={(e) => setShowFormulas(e.target.checked)}
                  />
                  <span>{t('sheet.showFormulas')}</span>
                </label>
                <div className="ufv-dropdown-sep" />
                <button
                  type="button"
                  className="ufv-dropdown-item"
                  onClick={() => {
                    closeAllMenus();
                    autoFitAllColumns();
                  }}
                >
                  <span>{t('sheet.autoFitCols')}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Unified Flexible Smart Filter Box (never overflows narrow panes) */}
        <div className="ufv-sheet-searchbox">
          {filterCol >= 0 && (
            <button
              type="button"
              className="ufv-col-chip"
              title={t('sheet.filterColSelectTitle')}
              onClick={() => {
                setFilterCol(-1);
                if (query.trim()) {
                  triggerFilterNow(query, {
                    columnIndex: undefined,
                    keepHeader,
                    matchExact,
                    useRegex,
                  });
                }
              }}
            >
              <span>{colIndexToLetter(filterCol)}</span>
              <span>×</span>
            </button>
          )}

          <input
            ref={filterInputRef}
            className="ufv-searchbox-input"
            placeholder={t('sheet.filterPlaceholder')}
            title={t('sheet.filterHelpTitle')}
            value={query}
            onChange={(e) => handleFilterChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                clearFilter();
                tableWrapRef.current?.focus({ preventScroll: true });
              } else if (e.key === 'Enter') {
                e.preventDefault();
                triggerFilterNow(query, currentFilterOptions, 0);
              }
            }}
          />

          {query && (
            <button
              type="button"
              className="ufv-searchbox-btn"
              title={t('sheet.filterClearTitle')}
              onClick={clearFilter}
            >
              <Icon name="close" />
            </button>
          )}

          <button
            type="button"
            className={`ufv-searchbox-btn ${matchExact ? 'ufv-searchbox-btn-active' : ''}`}
            title={t('sheet.filterExactTitle')}
            onClick={() => {
              const next = !matchExact;
              setMatchExact(next);
              if (query.trim()) {
                triggerFilterNow(query, { ...currentFilterOptions, matchExact: next });
              }
            }}
          >
            Aa
          </button>

          <button
            type="button"
            className={`ufv-searchbox-btn ${useRegex ? 'ufv-searchbox-btn-active' : ''}`}
            title={t('sheet.filterRegexTitle')}
            onClick={() => {
              const next = !useRegex;
              setUseRegex(next);
              if (query.trim()) {
                triggerFilterNow(query, { ...currentFilterOptions, useRegex: next });
              }
            }}
          >
            .*
          </button>

          <div className="ufv-menu-wrap">
            <button
              type="button"
              className={`ufv-searchbox-btn ${openMenu === 'filterOpts' || filterCol >= 0 ? 'ufv-searchbox-btn-active' : ''}`}
              title={t('sheet.filterOptsTitle')}
              aria-expanded={openMenu === 'filterOpts'}
              onClick={() => {
                setOpenColMenu(null);
                setContextCell(null);
                setOpenMenu((m) => (m === 'filterOpts' ? null : 'filterOpts'));
              }}
            >
              ▾
            </button>
            {openMenu === 'filterOpts' && (
              <div className="ufv-dropdown ufv-dropdown-right ufv-filter-popover">
                <label className="ufv-filter-pop-field">
                  <span className="ufv-dropdown-label">{t('sheet.filterColLabel')}</span>
                  <select
                    className="ufv-select ufv-filter-pop-select"
                    value={filterCol}
                    onChange={(e) => {
                      const nextCol = Number(e.target.value);
                      setFilterCol(nextCol);
                      if (query.trim()) {
                        triggerFilterNow(query, {
                          columnIndex: nextCol >= 0 ? nextCol : undefined,
                          keepHeader,
                          matchExact,
                          useRegex,
                        });
                      }
                    }}
                  >
                    <option value={-1}>{t('sheet.filterAllCols')}</option>
                    {columnOptions.map((opt) => (
                      <option key={opt.idx} value={opt.idx}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="ufv-dropdown-check">
                  <input
                    type="checkbox"
                    checked={keepHeader}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setKeepHeader(next);
                      if (query.trim()) {
                        triggerFilterNow(query, { ...currentFilterOptions, keepHeader: next });
                      }
                    }}
                  />
                  <span>{t('sheet.keepHeaderOpt')}</span>
                </label>

                <div className="ufv-dropdown-sep" />
                <div className="ufv-filter-syntax-tip">{t('sheet.filterSyntaxHint')}</div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: Classic Excel Formula Bar */}
      <div className="ufv-formula-bar">
        <span className="ufv-cell-ref" title={rangeRefLabel}>
          {rangeRefLabel}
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
            if (e.key === 'Enter') {
              e.preventDefault();
              commitCellEdit(formulaInput, e.shiftKey ? 'up' : 'down');
            }
            if (e.key === 'Escape') setEditing(false);
          }}
          onBlur={() => {
            if (editing) commitCellEdit(formulaInput);
          }}
        />
      </div>

      {isFiltering && (
        <div className={`ufv-sheet-bar ${filterError ? 'ufv-banner-err' : ''}`}>
          {filterError ? (
            <span className="ufv-field-error ufv-inline-icon">
              <Icon name="alert" />
              <span>{filterError}</span>
            </span>
          ) : (
            <span className="ufv-badge ufv-btn-active">
              {t('sheet.matchedRows', { filtered: filteredRows ?? rows.length, total: totalRows })}
            </span>
          )}
          {filterCol >= 0 && (
            <span className="ufv-badge">
              {columnOptions.find((o) => o.idx === filterCol)?.label ?? colIndexToLetter(filterCol)}
            </span>
          )}
          <span className="ufv-spacer" />
          {!filterError && (filteredRows ?? rows.length) > 0 && (
            <button
              type="button"
              className="ufv-btn"
              title={t('sheet.filterCopyTitle')}
              onClick={() =>
                getVsCodeApi().postMessage({
                  type: 'copyFilteredSpreadsheet',
                  sheetIndex: activeSheet,
                  filterQuery: query.trim(),
                  filterOptions: currentFilterOptions,
                })
              }
            >
              <Icon name="copy" />
              <span>{t('sheet.filterCopyBtn')}</span>
            </button>
          )}
          <button type="button" className="ufv-btn ufv-btn-ghost" onClick={clearFilter}>
            <Icon name="close" />
            <span>{t('sheet.filterResetBtn')}</span>
          </button>
        </div>
      )}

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
            type="button"
            className="ufv-btn ufv-btn-primary"
            onClick={() => {
              if (findText) {
                mutate({ op: 'replaceAll', sheetIndex: activeSheet, find: findText, replace: replaceText });
              }
            }}
          >
            {t('sheet.replaceAllBtn')}
          </button>
          <button type="button" className="ufv-btn ufv-btn-ghost" onClick={() => setShowReplace(false)}>
            {t('common.close')}
          </button>
        </div>
      )}

      <div
        ref={tableWrapRef}
        className="ufv-table-wrap"
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        onPaste={handleGridPaste}
      >
        <table
          className={`ufv-table ${wrapText ? 'ufv-table-wrap-text' : ''} ${freezeTopRow ? 'ufv-table-freeze-row1' : ''}`}
        >
          <colgroup>
            <col width={44} />
            {Array.from({ length: colCount }, (_, c) => (
              <col key={c} width={colWidths[c]} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th
                className="ufv-row-num ufv-corner-cell"
                onClick={() => {
                  if (displayedRows.length === 0) return;
                  setAnchor({ row: displayedRows[0].absRow, col: 0 });
                  setSelected({
                    row: displayedRows[displayedRows.length - 1].absRow,
                    col: colCount - 1,
                  });
                }}
              >
                #
              </th>
              {Array.from({ length: colCount }, (_, c) => {
                const isColSelected = c >= selRange.minCol && c <= selRange.maxCol;
                return (
                  <th
                    key={c}
                    className={`ufv-col-th ${filterCol === c ? 'ufv-col-th-filtered' : ''} ${isColSelected ? 'ufv-col-th-selected' : ''} ${openColMenu === c ? 'ufv-col-th-menu-open' : ''}`}
                    onClick={() => {
                      if (displayedRows.length === 0) return;
                      setAnchor({ row: displayedRows[0].absRow, col: c });
                      setSelected({ row: displayedRows[displayedRows.length - 1].absRow, col: c });
                    }}
                  >
                    <span>{colIndexToLetter(c)}</span>
                    <button
                      type="button"
                      className="ufv-col-menu-btn"
                      title={t('sheet.colMenuTitle')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenu(null);
                        setContextCell(null);
                        setOpenColMenu((cur) => (cur === c ? null : c));
                      }}
                    >
                      ▾
                    </button>
                    {openColMenu === c && (
                      <div
                        className="ufv-dropdown ufv-col-dropdown"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="ufv-dropdown-item"
                          disabled={!canEdit}
                          onClick={() => {
                            closeAllMenus();
                            mutate({ op: 'sortCol', sheetIndex: activeSheet, col: c, asc: true });
                          }}
                        >
                          <span>↑ {t('sheet.sortAscTitle')}</span>
                        </button>
                        <button
                          type="button"
                          className="ufv-dropdown-item"
                          disabled={!canEdit}
                          onClick={() => {
                            closeAllMenus();
                            mutate({ op: 'sortCol', sheetIndex: activeSheet, col: c, asc: false });
                          }}
                        >
                          <span>↓ {t('sheet.sortDescTitle')}</span>
                        </button>
                        <button
                          type="button"
                          className="ufv-dropdown-item"
                          onClick={() => {
                            closeAllMenus();
                            setFilterCol(c);
                            filterInputRef.current?.focus();
                          }}
                        >
                          <span>{t('sheet.filterThisCol')}</span>
                        </button>
                        <button
                          type="button"
                          className="ufv-dropdown-item"
                          onClick={() => {
                            closeAllMenus();
                            autoFitColumn(c);
                          }}
                        >
                          <span>{t('sheet.autoFitCol')}</span>
                        </button>
                        {canEdit && (
                          <>
                            <div className="ufv-dropdown-sep" />
                            <button
                              type="button"
                              className="ufv-dropdown-item"
                              onClick={() => {
                                closeAllMenus();
                                mutate({ op: 'insertCol', sheetIndex: activeSheet, atCol: c });
                              }}
                            >
                              <span>{t('sheet.insertColLeft')}</span>
                            </button>
                            <button
                              type="button"
                              className="ufv-dropdown-item"
                              onClick={() => {
                                closeAllMenus();
                                mutate({ op: 'insertCol', sheetIndex: activeSheet, atCol: c + 1 });
                              }}
                            >
                              <span>{t('sheet.insertColRight')}</span>
                            </button>
                            <button
                              type="button"
                              className="ufv-dropdown-item ufv-dropdown-danger"
                              onClick={() => {
                                closeAllMenus();
                                mutate({ op: 'deleteCol', sheetIndex: activeSheet, atCol: c });
                              }}
                            >
                              <span>{t('sheet.deleteColTitle')}</span>
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    <span
                      className="ufv-col-resizer"
                      title={t('sheet.colResizeTitle')}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        autoFitColumn(c);
                      }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        const th = e.currentTarget.parentElement;
                        const startW = colWidths[c] ?? th?.getBoundingClientRect().width ?? 140;
                        resizeRef.current = { col: c, startX: e.clientX, startW };
                      }}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {displayedRows.map(({ r, absRow, isPinnedHeader }) => {
              const isRowSelected = absRow >= selRange.minRow && absRow <= selRange.maxRow;
              return (
                <tr
                  key={isPinnedHeader ? 'pinned-header-0' : absRow}
                  className={absRow === 0 ? 'ufv-row-header' : ''}
                >
                  <td
                    className={`ufv-row-num ${isRowSelected ? 'ufv-row-num-selected' : ''}`}
                    onClick={() => {
                      setAnchor({ row: absRow, col: 0 });
                      setSelected({ row: absRow, col: colCount - 1 });
                      tableWrapRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    {absRow + 1}
                  </td>
                  {Array.from({ length: colCount }, (_, c) => {
                    const key = `${absRow}:${c}`;
                    if (mergeHiddenSet.has(key)) return null;
                    const span = mergeOriginMap.get(key);
                    const cell = r[c];
                    const isSel = selected.row === absRow && selected.col === c;
                    const inRange =
                      selRange.isMulti &&
                      absRow >= selRange.minRow &&
                      absRow <= selRange.maxRow &&
                      c >= selRange.minCol &&
                      c <= selRange.maxCol;
                    const isCtxHere = contextCell?.row === absRow && contextCell?.col === c;
                    const isNum = cell?.type === 'number';
                    const isFormula = Boolean(cell?.formula);
                    const displayVal = showFormulas && cell?.formula ? `=${cell.formula}` : cell?.value ?? '';
                    const shouldHighlight =
                      isFiltering &&
                      !isPinnedHeader &&
                      (filterCol < 0 || filterCol === c) &&
                      Boolean(displayVal);
                    return (
                      <td
                        key={c}
                        rowSpan={span?.rowSpan}
                        colSpan={span?.colSpan}
                        className={`${isSel ? 'ufv-cell-selected' : ''} ${inRange && !isSel ? 'ufv-cell-in-range' : ''} ${isNum ? 'ufv-cell-num' : ''} ${isFormula ? 'ufv-cell-formula' : ''} ${isCtxHere ? 'ufv-cell-ctx-host' : ''}`}
                        title={cell?.formula ? `=${cell.formula} → ${cell.value}` : cell?.value ?? ''}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          closeAllMenus();
                          if (e.shiftKey) {
                            setSelected({ row: absRow, col: c });
                            setEditing(false);
                          } else {
                            draggingRangeRef.current = true;
                            selectSingle(absRow, c);
                          }
                          tableWrapRef.current?.focus({ preventScroll: true });
                        }}
                        onMouseEnter={() => {
                          if (draggingRangeRef.current) {
                            setSelected({ row: absRow, col: c });
                          }
                        }}
                        onContextMenu={(e) => handleCellContextMenu(e, absRow, c)}
                        onDoubleClick={() => {
                          if (!canEdit) return;
                          selectSingle(absRow, c);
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
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitCellEdit(formulaInput, e.shiftKey ? 'up' : 'down');
                              } else if (e.key === 'Tab') {
                                e.preventDefault();
                                commitCellEdit(formulaInput, e.shiftKey ? 'left' : 'right');
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditing(false);
                                tableWrapRef.current?.focus({ preventScroll: true });
                              }
                            }}
                            onBlur={() => commitCellEdit(formulaInput)}
                          />
                        ) : shouldHighlight ? (
                          renderHighlightedText(displayVal, highlightTerms, matchExact, highlightRegex)
                        ) : (
                          displayVal
                        )}

                        {isCtxHere && (
                          <div
                            className="ufv-dropdown ufv-ctx-menu"
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="ufv-dropdown-item"
                              onClick={() => {
                                closeAllMenus();
                                copySelectionTsv();
                              }}
                            >
                              <span>{t('sheet.copySelection')}</span>
                              <span className="ufv-dropdown-kbd">Ctrl+C</span>
                            </button>
                            <button
                              type="button"
                              className="ufv-dropdown-item"
                              disabled={!canEdit}
                              onClick={() => {
                                closeAllMenus();
                                void pasteFromClipboardApi();
                              }}
                            >
                              <span>{t('sheet.pasteHere')}</span>
                              <span className="ufv-dropdown-kbd">Ctrl+V</span>
                            </button>
                            <button
                              type="button"
                              className="ufv-dropdown-item"
                              onClick={() => {
                                closeAllMenus();
                                filterByCellValue(c, cell?.value ?? '');
                              }}
                            >
                              <span>{t('sheet.filterByCell')}</span>
                            </button>
                            <div className="ufv-dropdown-sep" />
                            <button
                              type="button"
                              className="ufv-dropdown-item"
                              disabled={!canEdit}
                              onClick={() => {
                                closeAllMenus();
                                mutate({ op: 'sortCol', sheetIndex: activeSheet, col: c, asc: true });
                              }}
                            >
                              <span>↑ {t('sheet.sortAscTitle')}</span>
                            </button>
                            <button
                              type="button"
                              className="ufv-dropdown-item"
                              disabled={!canEdit}
                              onClick={() => {
                                closeAllMenus();
                                mutate({ op: 'sortCol', sheetIndex: activeSheet, col: c, asc: false });
                              }}
                            >
                              <span>↓ {t('sheet.sortDescTitle')}</span>
                            </button>
                            {canEdit && (
                              <>
                                <div className="ufv-dropdown-sep" />
                                <button
                                  type="button"
                                  className="ufv-dropdown-item"
                                  onClick={() => {
                                    closeAllMenus();
                                    mutate({ op: 'insertRow', sheetIndex: activeSheet, atRow: absRow });
                                  }}
                                >
                                  <span>{t('sheet.insertRowAbove')}</span>
                                </button>
                                <button
                                  type="button"
                                  className="ufv-dropdown-item"
                                  onClick={() => {
                                    closeAllMenus();
                                    mutate({ op: 'insertRow', sheetIndex: activeSheet, atRow: absRow + 1 });
                                  }}
                                >
                                  <span>{t('sheet.insertRowBelow')}</span>
                                </button>
                                <button
                                  type="button"
                                  className="ufv-dropdown-item ufv-dropdown-danger"
                                  onClick={() => {
                                    closeAllMenus();
                                    mutate({ op: 'deleteRow', sheetIndex: activeSheet, atRow: absRow });
                                  }}
                                >
                                  <span>{t('sheet.deleteRowTitle')}</span>
                                </button>
                                <div className="ufv-dropdown-sep" />
                                <button
                                  type="button"
                                  className="ufv-dropdown-item"
                                  onClick={() => {
                                    closeAllMenus();
                                    clearSelectedCells();
                                  }}
                                >
                                  <span>{t('sheet.clearCells')}</span>
                                  <span className="ufv-dropdown-kbd">Del</span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}

            {isFiltering && rows.length === 0 && (
              <tr>
                <td colSpan={colCount + 1} className="ufv-empty-filter-cell">
                  <div className="ufv-empty-filter-box">
                    <span>{t('sheet.filterNoMatches', { query: query.trim() })}</span>
                    <button type="button" className="ufv-btn ufv-btn-primary" onClick={clearFilter}>
                      {t('sheet.filterResetBtn')}
                    </button>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <footer className="ufv-sheet-footer">
        <div className="ufv-sheet-tabs">
          {canEdit && (
            <button
              type="button"
              className="ufv-btn ufv-btn-ghost"
              title={t('sheet.addSheetTitle')}
              onClick={() =>
                setDialog({
                  kind: 'prompt',
                  title: t('sheet.addSheetPrompt'),
                  defaultValue: `Sheet ${sheets.length + 1}`,
                  confirmLabel: '+',
                  cancelLabel: t('common.cancel'),
                  onConfirm: (name) => {
                    if (name) mutate({ op: 'addSheet', name });
                  },
                })
              }
            >
              +
            </button>
          )}
          {sheets.map((s, idx) => (
            <button
              type="button"
              key={`${s.name}-${idx}`}
              className={`ufv-sheet-tab ${idx === activeSheet ? 'ufv-sheet-tab-active' : ''}`}
              onClick={() => {
                setQuery('');
                setFilterCol(-1);
                setFilterError(undefined);
                requestPage(idx, 0, '');
              }}
              onDoubleClick={() => {
                if (!canEdit) return;
                setDialog({
                  kind: 'prompt',
                  title: t('sheet.renameSheetPrompt'),
                  defaultValue: s.name,
                  confirmLabel: t('common.rename'),
                  cancelLabel: t('common.cancel'),
                  onConfirm: (name) => {
                    if (name && name !== s.name) mutate({ op: 'renameSheet', sheetIndex: idx, name });
                  },
                });
              }}
              title={canEdit ? t('sheet.renameSheetTitle') : s.name}
            >
              <span>{s.name}</span>
              <span className="ufv-meta-muted">{s.rowCount}</span>
            </button>
          ))}
          {canEdit && sheets.length > 1 && (
            <button
              type="button"
              className="ufv-btn ufv-btn-ghost ufv-btn-danger"
              title={t('sheet.deleteSheetTitle')}
              onClick={() =>
                setDialog({
                  kind: 'confirm',
                  title: t('common.delete'),
                  message: t('sheet.deleteSheetConfirm', { name: sheetSummary?.name ?? '' }),
                  confirmLabel: t('common.delete'),
                  cancelLabel: t('common.cancel'),
                  danger: true,
                  onConfirm: () => mutate({ op: 'deleteSheet', sheetIndex: activeSheet }),
                })
              }
            >
              ×
            </button>
          )}
        </div>

        {/* Live Excel status bar aggregates + pager */}
        <div className="ufv-sheet-pager">
          {selectionStats && (
            <div className="ufv-excel-stats">
              <span>{t('sheet.statusCount', { val: selectionStats.nonEmpty })}</span>
              {selectionStats.numCount > 0 && (
                <>
                  <span>· {t('sheet.statusSum', { val: formatStatNum(selectionStats.sum) })}</span>
                  <span>· {t('sheet.statusAvg', { val: formatStatNum(selectionStats.avg) })}</span>
                  <span className="ufv-hide-narrow">
                    · {t('sheet.statusMin', { val: formatStatNum(selectionStats.min) })}
                  </span>
                  <span className="ufv-hide-narrow">
                    · {t('sheet.statusMax', { val: formatStatNum(selectionStats.max) })}
                  </span>
                </>
              )}
            </div>
          )}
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
            type="button"
            className="ufv-btn ufv-btn-ghost"
            disabled={startRow <= 0}
            title={t('sheet.prevPageTitle', { size: PAGE_SIZE })}
            onClick={() => requestPage(activeSheet, Math.max(0, startRow - PAGE_SIZE))}
          >
            ‹
          </button>
          <button
            type="button"
            className="ufv-btn ufv-btn-ghost"
            disabled={startRow + PAGE_SIZE >= effectiveTotal}
            title={t('sheet.nextPageTitle', { size: PAGE_SIZE })}
            onClick={() => requestPage(activeSheet, startRow + PAGE_SIZE)}
          >
            ›
          </button>
        </div>
      </footer>
      <DialogModal state={dialog} onClose={closeDialog} />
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
