// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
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

export default function ErdDesigner({ graph, onSelectTable }: Props) {
  const initialLayout = useMemo(() => computeErdLayout(graph), [graph]);
  const [nodes, setNodes] = useState<ErdNodeLayout[]>(initialLayout.nodes);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [search, setSearch] = useState('');
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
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

  const searchLower = search.trim().toLowerCase();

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

  if (graph.tables.length === 0) {
    return (
      <div className="ufv-center-state">
        <p className="ufv-meta-muted">Không có bảng nào để vẽ sơ đồ ERD.</p>
      </div>
    );
  }

  return (
    <div className="ufv-erd-root">
      <div className="ufv-sheet-bar">
        <input
          className="ufv-input ufv-search-input"
          placeholder="Tìm & định vị bảng…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && searchLower) {
              const found = nodes.find((n) => n.name.toLowerCase().includes(searchLower));
              if (found) focusTable(found.name);
            }
          }}
        />
        <button className="ufv-btn" onClick={autoLayout} title="Sắp xếp lại tự động theo nhóm liên kết">
          ↻ Auto Layout
        </button>
        <button className="ufv-btn" onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}>
          −
        </button>
        <span className="ufv-meta-muted">{Math.round(zoom * 100)}%</span>
        <button className="ufv-btn" onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}>
          +
        </button>
        <button
          className="ufv-btn"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
            setSelectedTable(null);
          }}
        >
          Reset
        </button>
        {selectedTable && onSelectTable && (
          <button className="ufv-btn ufv-btn-primary" onClick={() => onSelectTable(selectedTable)}>
            Mở bảng "{selectedTable}"
          </button>
        )}
        <span className="ufv-spacer" />
        <span className="ufv-badge">
          {graph.tables.length} bảng · {graph.edges.length} quan hệ FK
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
              const isMatch = searchLower.length > 0 && node.name.toLowerCase().includes(searchLower);
              const isDim =
                (selectedTable !== null && !connectedToSelected.has(node.name.toLowerCase())) ||
                (searchLower.length > 0 && !isMatch && !isSelected);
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
                  <rect width={node.width} height={node.height} rx={7} ry={7} className="ufv-erd-card" />
                  <rect
                    width={node.width}
                    height={ERD_HEADER_HEIGHT}
                    rx={7}
                    ry={7}
                    className={table.type === 'view' ? 'ufv-erd-head-view' : 'ufv-erd-head-table'}
                  />
                  <rect y={ERD_HEADER_HEIGHT - 8} width={node.width} height={8} className={table.type === 'view' ? 'ufv-erd-head-view' : 'ufv-erd-head-table'} />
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
                      + {hiddenCols} cột khác…
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}
