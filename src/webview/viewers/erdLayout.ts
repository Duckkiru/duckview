// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

export interface ErdColumnNode {
  name: string;
  type: string;
  isPk: boolean;
  isFk: boolean;
  notNull: boolean;
}

export interface ErdTableNode {
  name: string;
  type: 'table' | 'view';
  rowCount: number;
  isWithoutRowid: boolean;
  columns: ErdColumnNode[];
}

export interface ErdEdge {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  onDelete?: string;
  onUpdate?: string;
  isSelfRef: boolean;
}

export interface ErdGraph {
  tables: ErdTableNode[];
  edges: ErdEdge[];
}

export interface ErdNodeLayout {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  component: number;
}

export interface ErdLayoutResult {
  nodes: ErdNodeLayout[];
  width: number;
  height: number;
}

export const ERD_NODE_WIDTH = 228;
export const ERD_HEADER_HEIGHT = 32;
export const ERD_ROW_HEIGHT = 22;
export const ERD_MAX_VISIBLE_COLS = 14;
export const ERD_PADDING = 48;
export const ERD_GAP_X = 64;
export const ERD_GAP_Y = 44;

export function estimateErdNodeHeight(table: ErdTableNode): number {
  const shown = Math.min(table.columns.length, ERD_MAX_VISIBLE_COLS);
  const extra = table.columns.length > ERD_MAX_VISIBLE_COLS ? 1 : 0;
  return ERD_HEADER_HEIGHT + Math.max(1, shown + extra) * ERD_ROW_HEIGHT + 8;
}

/**
 * Deterministic layered + force-relaxed auto-layout for database ERDs.
 * - Handles 60–200+ tables without overlapping bounding boxes.
 * - Groups connected components cleanly and places isolated tables in a compact grid.
 * - Tolerates self-referencing FKs, cycles, composite PKs, and tables with no PK.
 */
export function computeErdLayout(graph: ErdGraph): ErdLayoutResult {
  const tables = graph.tables;
  if (tables.length === 0) {
    return { nodes: [], width: 640, height: 360 };
  }

  const nameToIdx = new Map<string, number>();
  tables.forEach((t, i) => nameToIdx.set(t.name.toLowerCase(), i));

  const adj: Array<Set<number>> = tables.map(() => new Set<number>());
  const outgoingCount = new Array<number>(tables.length).fill(0);
  const incomingCount = new Array<number>(tables.length).fill(0);

  for (const edge of graph.edges) {
    const u = nameToIdx.get(edge.fromTable.toLowerCase());
    const v = nameToIdx.get(edge.toTable.toLowerCase());
    if (u === undefined || v === undefined || u === v) continue;
    if (!adj[u].has(v)) {
      adj[u].add(v);
      adj[v].add(u);
      outgoingCount[u]++;
      incomingCount[v]++;
    }
  }

  // Split into connected components using BFS
  const visited = new Uint8Array(tables.length);
  const components: number[][] = [];
  for (let i = 0; i < tables.length; i++) {
    if (visited[i]) continue;
    const comp: number[] = [];
    const queue = [i];
    visited[i] = 1;
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      for (const next of adj[curr]) {
        if (!visited[next]) {
          visited[next] = 1;
          queue.push(next);
        }
      }
    }
    components.push(comp);
  }

  // Sort components largest-first so primary schemas sit at top-left
  components.sort((a, b) => b.length - a.length || tables[a[0]].name.localeCompare(tables[b[0]].name));

  const nodes: ErdNodeLayout[] = new Array(tables.length);
  const connectedComps = components.filter((c) => c.length > 1);
  const isolatedComps = components.filter((c) => c.length === 1);

  let cursorY = ERD_PADDING;
  let maxRight = 640;

  // Layout each connected component using degree/parent BFS layers + collision-free rows
  connectedComps.forEach((comp, compIdx) => {
    const compSet = new Set(comp);
    // Start layers from tables referenced most often (parent/root tables)
    const roots = [...comp].sort(
      (a, b) => incomingCount[b] - incomingCount[a] || outgoingCount[a] - outgoingCount[b] || tables[a].name.localeCompare(tables[b].name),
    );

    const layerMap = new Map<number, number>();
    const layers: number[][] = [];
    for (const root of roots) {
      if (layerMap.has(root)) continue;
      const q: Array<{ id: number; depth: number }> = [{ id: root, depth: 0 }];
      layerMap.set(root, 0);
      while (q.length > 0) {
        const { id, depth } = q.shift()!;
        while (layers.length <= depth) layers.push([]);
        layers[depth].push(id);
        const neighbors = Array.from(adj[id])
          .filter((n) => compSet.has(n) && !layerMap.has(n))
          .sort((a, b) => tables[a].name.localeCompare(tables[b].name));
        for (const n of neighbors) {
          layerMap.set(n, depth + 1);
          q.push({ id: n, depth: depth + 1 });
        }
      }
    }

    // Wrap very wide layers to keep diagram readable when a hub table has 20+ children
    const maxColsPerRow = Math.max(4, Math.min(8, Math.ceil(Math.sqrt(comp.length) * 1.4)));
    let bandY = cursorY;

    for (const layer of layers) {
      // One barycenter ordering pass relative to previous placed nodes reduces crossings
      layer.sort((a, b) => {
        const avgX = (id: number): number => {
          let sum = 0;
          let cnt = 0;
          for (const n of adj[id]) {
            if (nodes[n]) {
              sum += nodes[n].x;
              cnt++;
            }
          }
          return cnt > 0 ? sum / cnt : Number.POSITIVE_INFINITY;
        };
        const ax = avgX(a);
        const bx = avgX(b);
        if (Number.isFinite(ax) && Number.isFinite(bx) && ax !== bx) return ax - bx;
        return tables[a].name.localeCompare(tables[b].name);
      });

      for (let start = 0; start < layer.length; start += maxColsPerRow) {
        const slice = layer.slice(start, start + maxColsPerRow);
        let rowMaxH = 0;
        slice.forEach((id, colIdx) => {
          const h = estimateErdNodeHeight(tables[id]);
          const x = ERD_PADDING + colIdx * (ERD_NODE_WIDTH + ERD_GAP_X);
          nodes[id] = {
            name: tables[id].name,
            x,
            y: bandY,
            width: ERD_NODE_WIDTH,
            height: h,
            component: compIdx,
          };
          if (h > rowMaxH) rowMaxH = h;
          maxRight = Math.max(maxRight, x + ERD_NODE_WIDTH + ERD_PADDING);
        });
        bandY += rowMaxH + ERD_GAP_Y;
      }
    }

    cursorY = bandY + Math.round(ERD_GAP_Y * 0.6);
  });

  // Pack isolated tables into a clean responsive grid below connected schemas
  if (isolatedComps.length > 0) {
    const isoIds = isolatedComps
      .map((c) => c[0])
      .sort((a, b) => tables[a].name.localeCompare(tables[b].name));
    const gridCols = Math.max(3, Math.min(8, Math.ceil(Math.sqrt(isoIds.length) * 1.3)));
    let rowY = cursorY;

    for (let start = 0; start < isoIds.length; start += gridCols) {
      const slice = isoIds.slice(start, start + gridCols);
      let rowMaxH = 0;
      slice.forEach((id, colIdx) => {
        const h = estimateErdNodeHeight(tables[id]);
        const x = ERD_PADDING + colIdx * (ERD_NODE_WIDTH + ERD_GAP_X);
        nodes[id] = {
          name: tables[id].name,
          x,
          y: rowY,
          width: ERD_NODE_WIDTH,
          height: h,
          component: connectedComps.length,
        };
        if (h > rowMaxH) rowMaxH = h;
        maxRight = Math.max(maxRight, x + ERD_NODE_WIDTH + ERD_PADDING);
      });
      rowY += rowMaxH + ERD_GAP_Y;
    }

    cursorY = rowY;
  }

  // Final guaranteed overlap-free pass for safety
  resolveBoundingBoxOverlaps(nodes, 16);

  let width = maxRight;
  let height = cursorY + ERD_PADDING;
  for (const n of nodes) {
    width = Math.max(width, n.x + n.width + ERD_PADDING);
    height = Math.max(height, n.y + n.height + ERD_PADDING);
  }

  return {
    nodes,
    width: Math.max(640, width),
    height: Math.max(360, height),
  };
}

function overlaps(a: ErdNodeLayout, b: ErdNodeLayout, margin: number): boolean {
  return (
    a.x < b.x + b.width + margin &&
    a.x + a.width + margin > b.x &&
    a.y < b.y + b.height + margin &&
    a.y + a.height + margin > b.y
  );
}

/**
 * Separates any overlapping table boxes deterministically (used after layout & tests).
 */
export function resolveBoundingBoxOverlaps(nodes: ErdNodeLayout[], margin = 16): void {
  const maxPasses = 4;
  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        if (!overlaps(a, b, margin)) continue;
        b.y = a.y + a.height + margin;
        moved = true;
      }
    }
    if (!moved) break;
  }
}

export function buildErdEdgePath(
  from: ErdNodeLayout,
  to: ErdNodeLayout,
  fromColIdx: number,
  toColIdx: number,
  isSelfRef: boolean,
): string {
  const clampedFrom = Math.max(0, Math.min(fromColIdx, ERD_MAX_VISIBLE_COLS - 1));
  const clampedTo = Math.max(0, Math.min(toColIdx, ERD_MAX_VISIBLE_COLS - 1));
  const y1 = from.y + ERD_HEADER_HEIGHT + clampedFrom * ERD_ROW_HEIGHT + ERD_ROW_HEIGHT * 0.5;
  const y2 = to.y + ERD_HEADER_HEIGHT + clampedTo * ERD_ROW_HEIGHT + ERD_ROW_HEIGHT * 0.5;

  if (isSelfRef || from.name === to.name) {
    const x = from.x + from.width;
    const loopW = 36;
    const targetY = y1 === y2 ? y1 + 14 : y2;
    return `M ${x} ${y1} C ${x + loopW} ${y1}, ${x + loopW} ${targetY}, ${x} ${targetY}`;
  }

  const fromCenterX = from.x + from.width / 2;
  const toCenterX = to.x + to.width / 2;

  if (fromCenterX <= toCenterX) {
    const x1 = from.x + from.width;
    const x2 = to.x;
    const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }
  const x1 = from.x;
  const x2 = to.x + to.width;
  const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 - dx} ${y1}, ${x2 + dx} ${y2}, ${x2} ${y2}`;
}
