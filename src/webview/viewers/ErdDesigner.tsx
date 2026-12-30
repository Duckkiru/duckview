// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import { compileSmartMatcher } from '../../core/textSearch';
import { SearchBar } from '../components/SearchBar';
import { useI18n } from '../i18n';
import { getVsCodeApi } from '../vscodeApi';
import {
  ERD_HEADER_HEIGHT,
  ERD_MAX_VISIBLE_COLS,
  ERD_ROW_HEIGHT,
  buildErdEdgePath,
  computeErdLayout,
  type ErdGraph,
  type ErdNodeLayout,
} from './erdLayout';

interface Props {
  graph: ErdGraph;
  onSelectTable?: (tableName: string) => void;
}

function escapeXmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export default function ErdDesigner({ graph, onSelectTable }: Props) {
  const { t } = useI18n();
  const initialLayout = useMemo(() => computeErdLayout(graph), [graph]);
  const [nodes, setNodes] = useState<ErdNodeLayout[]>(initialLayout.nodes);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [search, setSearch] = useState('');
  const [searchExact, setSearchExact] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [matchCursor, setMatchCursor] = useState(0);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState({ w: 900, h: 600 });
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<
    | { mode: 'node'; name: string; startX: number; startY: number; origX: number; origY: number }
    | { mode: 'pan'; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);

  useEffect(() => {
    setNodes(initialLayout.nodes);
    setPan({ x: 0, y: 0 });
    setZoom(initialLayout.nodes.length > 24 ? 0.65 : initialLayout.nodes.length > 10 ? 0.85 : 1);
  }, [initialLayout]);

  useEffect(() => {
    const updateSize = () => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        setViewportSize({ w: rect.width, h: rect.height });
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  const sortedTableNames = useMemo(
    () => [...graph.tables].map((t) => t.name).sort((a, b) => a.localeCompare(b)),
    [graph.tables],
  );

  const nodeMap = useMemo(() => {
    const m = new Map<string, ErdNodeLayout>();
    for (const n of nodes) m.set(n.name.toLowerCase(), n);
    return m;
  }, [nodes]);

  const tableMap = useMemo(() => {
    const m = new Map<string, ErdGraph['tables'][number]>();
    for (const t of graph.tables) m.set(t.name.toLowerCase(), t);
    return m;
  }, [graph.tables]);

  const { matchedTableSet, matchedTableList, searchError } = useMemo(() => {
    const trimmed = search.trim();
    const set = new Set<string>();
    const list: string[] = [];
    if (!trimmed) return { matchedTableSet: set, matchedTableList: list, searchError: undefined as string | undefined };
    const matcher = compileSmartMatcher(trimmed, { matchExact: searchExact, useRegex: searchRegex });
    if (matcher.error) return { matchedTableSet: set, matchedTableList: list, searchError: matcher.error };
    for (const tb of graph.tables) {
      const hay = `${tb.name}\x1f${tb.columns.map((c) => c.name).join('\x1f')}`;
      if (matcher.test(hay)) {
        set.add(tb.name.toLowerCase());
        list.push(tb.name);
      }
    }
    return { matchedTableSet: set, matchedTableList: list, searchError: undefined };
  }, [graph.tables, search, searchExact, searchRegex]);

  const canvasBounds = useMemo(() => {
    let w = initialLayout.width;
    let h = initialLayout.height;
    for (const n of nodes) {
      w = Math.max(w, n.x + n.width + 64);
      h = Math.max(h, n.y + n.height + 64);
    }
    return { w, h };
  }, [nodes, initialLayout.width, initialLayout.height]);

  const connectedToSelected = useMemo(() => {
    const set = new Set<string>();
    if (!selectedTable) return set;
    const key = selectedTable.toLowerCase();
    set.add(key);
    for (const e of graph.edges) {
      if (e.fromTable.toLowerCase() === key) set.add(e.toTable.toLowerCase());
      if (e.toTable.toLowerCase() === key) set.add(e.fromTable.toLowerCase());
    }
    return set;
  }, [selectedTable, graph.edges]);

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (e.clientX - drag.startX) / zoom;
    const dy = (e.clientY - drag.startY) / zoom;
    if (drag.mode === 'pan') {
      setPan({ x: drag.origX + (e.clientX - drag.startX), y: drag.origY + (e.clientY - drag.startY) });
      return;
    }
    setNodes((prev) =>
      prev.map((n) => (n.name === drag.name ? { ...n, x: Math.max(0, drag.origX + dx), y: Math.max(0, drag.origY + dy) } : n)),
    );
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.9;
    setZoom((z) => Math.max(0.2, Math.min(2.5, Number((z * factor).toFixed(2)))));
  };

  const autoLayout = () => {
    const fresh = computeErdLayout(graph);
    setNodes(fresh.nodes);
    setPan({ x: 0, y: 0 });
  };

  const fitToScreen = () => {
    const rect = svgRef.current?.getBoundingClientRect();
    const vw = rect?.width || viewportSize.w;
    const vh = rect?.height || viewportSize.h;
    if (nodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = 0;
    let maxY = 0;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    const contentW = Math.max(100, maxX - minX + 64);
    const contentH = Math.max(100, maxY - minY + 64);
    const nextZoom = Math.max(0.2, Math.min(1.5, Number(Math.min(vw / contentW, vh / contentH).toFixed(2))));
    setZoom(nextZoom);
    setPan({
      x: Math.round((vw - (maxX - minX) * nextZoom) / 2 - minX * nextZoom),
      y: Math.round((vh - (maxY - minY) * nextZoom) / 2 - minY * nextZoom),
    });
  };

  const focusTable = (name: string) => {
    setSelectedTable(name);
    const n = nodeMap.get(name.toLowerCase());
    const rect = svgRef.current?.getBoundingClientRect();
    if (!n || !rect) return;
    setPan({
      x: Math.round(rect.width / 2 - (n.x + n.width / 2) * zoom),
      y: Math.round(rect.height / 2 - (n.y + n.height / 2) * zoom),
    });
  };

  const exportErdSvg = () => {
    const edgeSvg = graph.edges
      .map((edge) => {
        const fromNode = nodeMap.get(edge.fromTable.toLowerCase());
        const toNode = nodeMap.get(edge.toTable.toLowerCase());
        if (!fromNode || !toNode) return '';
        const fromTable = tableMap.get(edge.fromTable.toLowerCase());
        const toTable = tableMap.get(edge.toTable.toLowerCase());
        const fc = Math.max(0, fromTable?.columns.findIndex((c) => c.name.toLowerCase() === edge.fromColumn.toLowerCase()) ?? 0);
        const tc = Math.max(0, toTable?.columns.findIndex((c) => c.name.toLowerCase() === edge.toColumn.toLowerCase()) ?? 0);
        const d = buildErdEdgePath(fromNode, toNode, fc, tc, edge.isSelfRef);
        return `<path d="${d}" fill="none" stroke="#64748b" stroke-width="1.4" marker-end="url(#arrow)" />`;
      })
      .join('\n');

    const nodeSvg = nodes
      .map((node) => {
        const table = tableMap.get(node.name.toLowerCase());
        if (!table) return '';
        const shown = table.columns.slice(0, ERD_MAX_VISIBLE_COLS);
        const colsSvg = shown
          .map((col, idx) => {
            const y = ERD_HEADER_HEIGHT + idx * ERD_ROW_HEIGHT + 16;
            const badge = col.isPk && col.isFk ? 'PF' : col.isPk ? 'PK' : col.isFk ? 'FK' : '';
            const badgeEl = badge
              ? `<text x="9" y="${y}" font-size="9.5" font-weight="700" fill="${col.isPk ? '#d97706' : '#2563eb'}">${badge}</text>`
              : '';
            return `${badgeEl}<text x="${badge ? 30 : 10}" y="${y}" font-size="11" fill="#1e293b">${escapeXmlAttr(col.name.slice(0, 18))}</text><text x="${node.width - 10}" y="${y}" text-anchor="end" font-size="10" fill="#64748b">${escapeXmlAttr((col.type || 'ANY').slice(0, 10))}</text>`;
          })
          .join('');
        return `<g transform="translate(${node.x},${node.y})"><rect width="${node.width}" height="${node.height}" rx="16" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.2" /><rect width="${node.width}" height="${ERD_HEADER_HEIGHT}" rx="16" fill="${table.type === 'view' ? '#e0f2fe' : '#f3e8ff'}" /><rect y="${ERD_HEADER_HEIGHT - 16}" width="${node.width}" height="16" fill="${table.type === 'view' ? '#e0f2fe' : '#f3e8ff'}" /><text x="10" y="21" font-size="12" font-weight="700" fill="#0f172a">${escapeXmlAttr(table.name)}</text>${colsSvg}</g>`;
      })
      .join('\n');

    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(canvasBounds.w)}" height="${Math.ceil(canvasBounds.h)}" viewBox="0 0 ${Math.ceil(canvasBounds.w)} ${Math.ceil(canvasBounds.h)}" font-family="ui-monospace, Consolas, monospace">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b"/></marker></defs>
<rect width="100%" height="100%" fill="#f8fafc" />
${edgeSvg}
${nodeSvg}
</svg>`;

    getVsCodeApi().postMessage({ type: 'saveErdSvg', svg, suggestedName: 'database-erd.svg' });
  };

  if (graph.tables.length === 0) {
    return (
      <div className="ufv-center-state">
        <p className="ufv-meta-muted">{t('erd.empty')}</p>
      </div>
    );
  }

  // Minimap metrics (180x112 box)
  const miniW = 180;
  const miniH = 112;
  const miniScale = Math.min(miniW / Math.max(1, canvasBounds.w), miniH / Math.max(1, canvasBounds.h));
  const viewRectX = (-pan.x / zoom) * miniScale;
  const viewRectY = (-pan.y / zoom) * miniScale;
  const viewRectW = (viewportSize.w / zoom) * miniScale;
  const viewRectH = (viewportSize.h / zoom) * miniScale;

  return (
    <div className="ufv-erd-root">
      <div className="ufv-sheet-bar">
        <SearchBar
          bindCtrlF
          query={search}
          onQueryChange={(val) => {
            setSearch(val);
            setMatchCursor(0);
          }}
          placeholder={t('search.erdPlaceholder')}
          matchExact={searchExact}
          onToggleExact={() => setSearchExact((v) => !v)}
          useRegex={searchRegex}
          onToggleRegex={() => setSearchRegex((v) => !v)}
          matchCount={search.trim() ? matchedTableList.length : undefined}
          activeMatch={matchedTableList.length > 0 ? matchCursor % matchedTableList.length : undefined}
          error={searchError}
          onPrev={() => {
            if (matchedTableList.length === 0) return;
            const next = (matchCursor - 1 + matchedTableList.length) % matchedTableList.length;
            setMatchCursor(next);
            focusTable(matchedTableList[next]);
          }}
          onNext={() => {
            if (matchedTableList.length === 0) return;
            const next = (matchCursor + 1) % matchedTableList.length;
            setMatchCursor(next);
            focusTable(matchedTableList[next]);
          }}
        />
        <select
          className="ufv-select"
          value={selectedTable ?? ''}
          onChange={(e) => {
            if (e.target.value) focusTable(e.target.value);
          }}
          title={t('erd.jumpTitle')}
        >
          <option value="">{t('erd.jumpDefault')}</option>
          {sortedTableNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button className="ufv-btn" onClick={autoLayout} title={t('erd.autoLayoutTitle')}>
          ↻ Auto Layout
        </button>
        <button className="ufv-btn" onClick={fitToScreen} title={t('erd.fitTitle')}>
          ⊡ {t('common.fit')}
        </button>
        <button className="ufv-btn" onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}>
          −
        </button>
        <span className="ufv-meta-muted">{Math.round(zoom * 100)}%</span>
        <button className="ufv-btn" onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}>
          +
        </button>
        <button className="ufv-btn" onClick={exportErdSvg} title={t('erd.exportSvgTitle')}>
          ⬇ SVG
        </button>
        {selectedTable && onSelectTable && (
          <button className="ufv-btn ufv-btn-primary" onClick={() => onSelectTable(selectedTable)}>
            {t('erd.openTableBtn', { name: selectedTable })}
          </button>
        )}
        <span className="ufv-spacer" />
        <span className="ufv-badge">
          {t('erd.statsBadge', { tables: graph.tables.length, edges: graph.edges.length })}
        </span>
      </div>

      <div className="ufv-erd-canvas-wrap">
        <svg
          ref={svgRef}
          className="ufv-erd-svg"
          onPointerDown={(e) => {
            if (e.target === svgRef.current) {
              setSelectedTable(null);
              dragRef.current = { mode: 'pan', startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
            }
          }}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerLeave={endDrag}
          onWheel={onWheel}
        >
          <defs>
            <marker id="ufv-erd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" className="ufv-erd-arrow-head" />
            </marker>
            <marker id="ufv-erd-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" className="ufv-erd-arrow-head-active" />
            </marker>
          </defs>

          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            <rect x={0} y={0} width={canvasBounds.w} height={canvasBounds.h} className="ufv-erd-bg-hit" />

            {graph.edges.map((edge) => {
              const fromNode = nodeMap.get(edge.fromTable.toLowerCase());
              const toNode = nodeMap.get(edge.toTable.toLowerCase());
              if (!fromNode || !toNode) return null;
              const fromTable = tableMap.get(edge.fromTable.toLowerCase());
              const toTable = tableMap.get(edge.toTable.toLowerCase());
              const fromColIdx = Math.max(
                0,
                fromTable?.columns.findIndex((c) => c.name.toLowerCase() === edge.fromColumn.toLowerCase()) ?? 0,
              );
              const toColIdx = Math.max(
                0,
                toTable?.columns.findIndex((c) => c.name.toLowerCase() === edge.toColumn.toLowerCase()) ?? 0,
              );
              const isActive =
                selectedTable !== null &&
                (edge.fromTable.toLowerCase() === selectedTable.toLowerCase() ||
                  edge.toTable.toLowerCase() === selectedTable.toLowerCase());
              const isDim = selectedTable !== null && !isActive;
              const d = buildErdEdgePath(fromNode, toNode, fromColIdx, toColIdx, edge.isSelfRef);
              return (
                <path
                  key={edge.id}
                  d={d}
                  className={`ufv-erd-edge ${isActive ? 'ufv-erd-edge-active' : ''} ${isDim ? 'ufv-erd-edge-dim' : ''}`}
                  markerEnd={isActive ? 'url(#ufv-erd-arrow-active)' : 'url(#ufv-erd-arrow)'}
                >
                  <title>{`${edge.fromTable}.${edge.fromColumn} → ${edge.toTable}.${edge.toColumn}${edge.onDelete ? ` (ON DELETE ${edge.onDelete})` : ''}`}</title>
                </path>
              );
            })}

            {nodes.map((node) => {
              const table = tableMap.get(node.name.toLowerCase());
              if (!table) return null;
              const isSelected = selectedTable?.toLowerCase() === node.name.toLowerCase();
              const isMatch = search.trim().length > 0 && matchedTableSet.has(node.name.toLowerCase());
              const isDim =
                (selectedTable !== null && !connectedToSelected.has(node.name.toLowerCase())) ||
                (search.trim().length > 0 && !isMatch && !isSelected);
              const shownCols = table.columns.slice(0, ERD_MAX_VISIBLE_COLS);
              const hiddenCols = table.columns.length - shownCols.length;

              return (
                <g
                  key={node.name}
                  transform={`translate(${node.x}, ${node.y})`}
                  className={`ufv-erd-node ${isSelected ? 'ufv-erd-node-selected' : ''} ${isMatch ? 'ufv-erd-node-match' : ''} ${isDim ? 'ufv-erd-node-dim' : ''}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedTable(node.name);
                    dragRef.current = {
                      mode: 'node',
                      name: node.name,
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: node.x,
                      origY: node.y,
                    };
                  }}
                  onDoubleClick={() => onSelectTable?.(node.name)}
                >
                  <rect width={node.width} height={node.height} rx={16} ry={16} className="ufv-erd-card" />
                  <rect
                    width={node.width}
                    height={ERD_HEADER_HEIGHT}
                    rx={16}
                    ry={16}
                    className={table.type === 'view' ? 'ufv-erd-head-view' : 'ufv-erd-head-table'}
                  />
                  <rect y={ERD_HEADER_HEIGHT - 16} width={node.width} height={16} className={table.type === 'view' ? 'ufv-erd-head-view' : 'ufv-erd-head-table'} />
                  <text x={10} y={21} className="ufv-erd-title">
                    {table.name.length > 21 ? `${table.name.slice(0, 20)}…` : table.name}
                  </text>
                  <text x={node.width - 10} y={20} textAnchor="end" className="ufv-erd-count">
                    {table.rowCount >= 0 ? table.rowCount : table.type === 'view' ? 'VIEW' : ''}
                  </text>

                  {shownCols.map((col, idx) => {
                    const y = ERD_HEADER_HEIGHT + idx * ERD_ROW_HEIGHT + 16;
                    const badge = col.isPk && col.isFk ? 'PF' : col.isPk ? 'PK' : col.isFk ? 'FK' : '';
                    return (
                      <g key={col.name}>
                        {badge && (
                          <text
                            x={9}
                            y={y}
                            className={`ufv-erd-col-badge ${col.isPk ? 'ufv-erd-pk' : 'ufv-erd-fk'}`}
                          >
                            {badge}
                          </text>
                        )}
                        <text x={badge ? 30 : 10} y={y} className="ufv-erd-col-name">
                          {col.name.length > 16 ? `${col.name.slice(0, 15)}…` : col.name}
                        </text>
                        <text x={node.width - 10} y={y} textAnchor="end" className="ufv-erd-col-type">
                          {(col.type || 'ANY').slice(0, 10)}
                        </text>
                      </g>
                    );
                  })}

                  {hiddenCols > 0 && (
                    <text x={10} y={ERD_HEADER_HEIGHT + shownCols.length * ERD_ROW_HEIGHT + 16} className="ufv-erd-col-type">
                      {t('erd.moreCols', { count: hiddenCols })}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        <div className="ufv-erd-minimap" title={t('erd.minimapTitle')}>
          <svg
            width={miniW}
            height={miniH}
            viewBox={`0 0 ${miniW} ${miniH}`}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const cx = (e.clientX - rect.left) / miniScale;
              const cy = (e.clientY - rect.top) / miniScale;
              setPan({
                x: Math.round(viewportSize.w / 2 - cx * zoom),
                y: Math.round(viewportSize.h / 2 - cy * zoom),
              });
            }}
          >
            {nodes.map((n) => (
              <rect
                key={n.name}
                x={n.x * miniScale}
                y={n.y * miniScale}
                width={Math.max(3, n.width * miniScale)}
                height={Math.max(2, n.height * miniScale)}
                className={selectedTable?.toLowerCase() === n.name.toLowerCase() ? 'ufv-mini-node-sel' : 'ufv-mini-node'}
              />
            ))}
            <rect
              x={viewRectX}
              y={viewRectY}
              width={Math.max(8, viewRectW)}
              height={Math.max(6, viewRectH)}
              className="ufv-mini-viewport"
            />
          </svg>
        </div>
      </div>
    </div>
  );
}
