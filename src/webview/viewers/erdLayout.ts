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
  crossings: number;
}

export const ERD_NODE_WIDTH = 228;
export const ERD_HEADER_HEIGHT = 32;
export const ERD_ROW_HEIGHT = 22;
export const ERD_MAX_VISIBLE_COLS = 14;
export const ERD_PADDING = 48;
export const ERD_GAP_X = 64;
export const ERD_GAP_Y = 48;

export function estimateErdNodeHeight(table: ErdTableNode): number {
  const shown = Math.min(table.columns.length, ERD_MAX_VISIBLE_COLS);
  const extra = table.columns.length > ERD_MAX_VISIBLE_COLS ? 1 : 0;
  return ERD_HEADER_HEIGHT + Math.max(1, shown + extra) * ERD_ROW_HEIGHT + 8;
}

/**
 * Counts edge crossings between two adjacent Sugiyama layers (inversion count).
 */
export function countLayerCrossings(
  upper: number[],
  lower: number[],
  directedEdges: Array<[number, number]>,
): number {
  const upperPos = new Map<number, number>();
  const lowerPos = new Map<number, number>();
  upper.forEach((id, i) => upperPos.set(id, i));
  lower.forEach((id, i) => lowerPos.set(id, i));

  const pairs: Array<[number, number]> = [];
  for (const [u, v] of directedEdges) {
    const up = upperPos.get(u);
    const lp = lowerPos.get(v);
    if (up !== undefined && lp !== undefined) {
      pairs.push([up, lp]);
    } else {
      const upRev = upperPos.get(v);
      const lpRev = lowerPos.get(u);
      if (upRev !== undefined && lpRev !== undefined) {
        pairs.push([upRev, lpRev]);
      }
    }
  }

  let crossings = 0;
  for (let i = 0; i < pairs.length; i++) {
    const [u1, l1] = pairs[i];
    for (let j = i + 1; j < pairs.length; j++) {
      const [u2, l2] = pairs[j];
      if ((u1 < u2 && l1 > l2) || (u1 > u2 && l1 < l2)) {
        crossings++;
      }
    }
  }
  return crossings;
}

function countTotalCrossings(layers: number[][], directedEdges: Array<[number, number]>): number {
  let total = 0;
  for (let i = 0; i + 1 < layers.length; i++) {
    total += countLayerCrossings(layers[i], layers[i + 1], directedEdges);
  }
  return total;
}

/**
 * Sugiyama-grade layered DAG auto-layout + Multi-Pass Crossing Minimization
 * + Skyline 2D Bin Packing for isolated tables + O(N log N) Sweep-Line Overlap Guard.
 *
 * Hierarchy convention: referenced parent table sits ABOVE referencing child table
 * (`toTable -> fromTable` DAG edge), breaking cycles cleanly via 3-color DFS back-edge reversal.
 */
export function computeErdLayout(graph: ErdGraph): ErdLayoutResult {
  const tables = graph.tables;
  if (tables.length === 0) {
    return { nodes: [], width: 640, height: 360, crossings: 0 };
  }

  const nameToIdx = new Map<string, number>();
  tables.forEach((t, i) => nameToIdx.set(t.name.toLowerCase(), i));

  // Build undirected adjacency for components & directed parent->child edges for Sugiyama
  const undirected: Array<Set<number>> = tables.map(() => new Set<number>());
  const rawDirected: Array<[number, number]> = [];
  const seenEdge = new Set<string>();

  for (const edge of graph.edges) {
    const child = nameToIdx.get(edge.fromTable.toLowerCase());
    const parent = nameToIdx.get(edge.toTable.toLowerCase());
    if (child === undefined || parent === undefined || child === parent) continue;
    undirected[child].add(parent);
    undirected[parent].add(child);
    const key = `${parent}->${child}`;
    if (!seenEdge.has(key)) {
      seenEdge.add(key);
      rawDirected.push([parent, child]);
    }
  }

  // Split connected components via BFS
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
      for (const next of undirected[curr]) {
        if (!visited[next]) {
          visited[next] = 1;
          queue.push(next);
        }
      }
    }
    components.push(comp);
  }

  components.sort((a, b) => b.length - a.length || tables[a[0]].name.localeCompare(tables[b[0]].name));

  const nodes: ErdNodeLayout[] = new Array(tables.length);
  const connectedComps = components.filter((c) => c.length > 1);
  const isolatedComps = components.filter((c) => c.length === 1);

  let cursorY = ERD_PADDING;
  let maxRight = 640;
  let totalCrossings = 0;

  connectedComps.forEach((comp, compIdx) => {
    const compSet = new Set(comp);
    const compEdges = rawDirected.filter(([u, v]) => compSet.has(u) && compSet.has(v));

    // Step 1: Cycle removal (3-color DFS — reverse back-edges to obtain a clean DAG)
    const outMap = new Map<number, number[]>();
    for (const id of comp) outMap.set(id, []);
    for (const [u, v] of compEdges) outMap.get(u)!.push(v);

    const color = new Map<number, 0 | 1 | 2>();
    const dagEdges: Array<[number, number]> = [];
    const dagOut = new Map<number, number[]>();
    const dagIn = new Map<number, number[]>();
    for (const id of comp) {
      dagOut.set(id, []);
      dagIn.set(id, []);
    }

    const dfsBreak = (u: number) => {
      color.set(u, 1);
      for (const v of outMap.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          // Back-edge creates a cycle -> reverse direction for layering
          dagEdges.push([v, u]);
          dagOut.get(v)!.push(u);
          dagIn.get(u)!.push(v);
        } else {
          dagEdges.push([u, v]);
          dagOut.get(u)!.push(v);
          dagIn.get(v)!.push(u);
          if (c === 0) dfsBreak(v);
        }
      }
      color.set(u, 2);
    };

    const sortedNodes = [...comp].sort((a, b) => tables[a].name.localeCompare(tables[b].name));
    for (const id of sortedNodes) {
      if ((color.get(id) ?? 0) === 0) dfsBreak(id);
    }

    // Step 2: Longest-Path Layer Assignment (Kahn topological order)
    const inDeg = new Map<number, number>();
    const rank = new Map<number, number>();
    const q: number[] = [];
    for (const id of sortedNodes) {
      const deg = dagIn.get(id)!.length;
      inDeg.set(id, deg);
      rank.set(id, 0);
      if (deg === 0) q.push(id);
    }

    while (q.length > 0) {
      const u = q.shift()!;
      const rU = rank.get(u) ?? 0;
      for (const v of dagOut.get(u) ?? []) {
        if ((rank.get(v) ?? 0) < rU + 1) {
          rank.set(v, rU + 1);
        }
        const nextDeg = (inDeg.get(v) ?? 1) - 1;
        inDeg.set(v, nextDeg);
        if (nextDeg === 0) q.push(v);
      }
    }

    const layers: number[][] = [];
    for (const id of sortedNodes) {
      const r = rank.get(id) ?? 0;
      while (layers.length <= r) layers.push([]);
      layers[r].push(id);
    }

    // Step 3: Multi-Pass Sweeping Barycenter + Adjacent-Swap Crossing Minimization (6 passes)
    const orderByNeighborBarycenter = (targetLayer: number[], fixedLayer: number[]) => {
      const fixedPos = new Map<number, number>();
      fixedLayer.forEach((id, i) => fixedPos.set(id, i));

      const score = new Map<number, number>();
      targetLayer.forEach((id, origIdx) => {
        let sum = 0;
        let cnt = 0;
        for (const n of undirected[id]) {
          const p = fixedPos.get(n);
          if (p !== undefined) {
            sum += p;
            cnt++;
          }
        }
        score.set(id, cnt > 0 ? sum / cnt : origIdx + 0.001);
      });

      targetLayer.sort((a, b) => {
        const diff = (score.get(a) ?? 0) - (score.get(b) ?? 0);
        return Math.abs(diff) > 1e-6 ? diff : tables[a].name.localeCompare(tables[b].name);
      });
    };

    const adjacentSwapRefine = (layerIdx: number) => {
      const layer = layers[layerIdx];
      if (layer.length < 2) return;
      const evalLocal = () => {
        let c = 0;
        if (layerIdx > 0) c += countLayerCrossings(layers[layerIdx - 1], layer, dagEdges);
        if (layerIdx + 1 < layers.length) c += countLayerCrossings(layer, layers[layerIdx + 1], dagEdges);
        return c;
      };
      let improved = true;
      let guard = 0;
      while (improved && guard < 4) {
        improved = false;
        guard++;
        for (let i = 0; i + 1 < layer.length; i++) {
          const before = evalLocal();
          const tmp = layer[i];
          layer[i] = layer[i + 1];
          layer[i + 1] = tmp;
          const after = evalLocal();
          if (after < before) {
            improved = true;
          } else {
            layer[i + 1] = layer[i];
            layer[i] = tmp;
          }
        }
      }
    };

    for (let sweep = 0; sweep < 6; sweep++) {
      // Top-down barycenter + swap
      for (let l = 1; l < layers.length; l++) {
        orderByNeighborBarycenter(layers[l], layers[l - 1]);
        adjacentSwapRefine(l);
      }
      // Bottom-up barycenter + swap
      for (let l = layers.length - 2; l >= 0; l--) {
        orderByNeighborBarycenter(layers[l], layers[l + 1]);
        adjacentSwapRefine(l);
      }
    }

    totalCrossings += countTotalCrossings(layers, dagEdges);

    // Step 4: Centered coordinate assignment with hub-layer wrapping
    const maxColsPerRow = Math.max(4, Math.min(8, Math.ceil(Math.sqrt(comp.length) * 1.45)));
    const widestRowCount = Math.min(
      maxColsPerRow,
      Math.max(...layers.map((l) => l.length), 1),
    );
    const compPixelWidth = widestRowCount * (ERD_NODE_WIDTH + ERD_GAP_X) - ERD_GAP_X;
    let bandY = cursorY;

    for (const layer of layers) {
      for (let start = 0; start < layer.length; start += maxColsPerRow) {
        const slice = layer.slice(start, start + maxColsPerRow);
        const sliceWidth = slice.length * (ERD_NODE_WIDTH + ERD_GAP_X) - ERD_GAP_X;
        const offsetX = ERD_PADDING + Math.max(0, Math.round((compPixelWidth - sliceWidth) / 2));
        let rowMaxH = 0;

        slice.forEach((id, colIdx) => {
          const h = estimateErdNodeHeight(tables[id]);
          const x = offsetX + colIdx * (ERD_NODE_WIDTH + ERD_GAP_X);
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

    cursorY = bandY + Math.round(ERD_GAP_Y * 0.5);
  });

  // Step 5: Skyline 2D Bin Packing for isolated tables (compact aspect ratio!)
  if (isolatedComps.length > 0) {
    const isoIds = isolatedComps
      .map((c) => c[0])
      .sort((a, b) => estimateErdNodeHeight(tables[b]) - estimateErdNodeHeight(tables[a]) || tables[a].name.localeCompare(tables[b].name));

    const numCols = Math.max(3, Math.min(8, Math.ceil(Math.sqrt(isoIds.length * 1.45))));
    const colHeights = new Array<number>(numCols).fill(cursorY);

    for (const id of isoIds) {
      // Pick the shortest skyline column (greedy best-height fit)
      let bestCol = 0;
      for (let c = 1; c < numCols; c++) {
        if (colHeights[c] < colHeights[bestCol]) bestCol = c;
      }
      const h = estimateErdNodeHeight(tables[id]);
      const x = ERD_PADDING + bestCol * (ERD_NODE_WIDTH + ERD_GAP_X);
      const y = colHeights[bestCol];
      nodes[id] = {
        name: tables[id].name,
        x,
        y,
        width: ERD_NODE_WIDTH,
        height: h,
        component: connectedComps.length,
      };
      colHeights[bestCol] = y + h + ERD_GAP_Y;
      maxRight = Math.max(maxRight, x + ERD_NODE_WIDTH + ERD_PADDING);
    }

    cursorY = Math.max(...colHeights);
  }

  // Step 6: O(N log N) Sweep-Line Overlap Elimination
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
    crossings: totalCrossings,
  };
}

/**
 * O(N log N) Sweep-Line collision resolver: sorts nodes by Y and only compares
 * against active overlapping vertical intervals.
 */
export function resolveBoundingBoxOverlaps(nodes: ErdNodeLayout[], margin = 16): void {
  if (nodes.length < 2) return;
  const order = nodes.map((_, idx) => idx);

  for (let pass = 0; pass < 3; pass++) {
    order.sort((a, b) => nodes[a].y - nodes[b].y || nodes[a].x - nodes[b].x);
    let moved = false;
    const active: number[] = [];

    for (const idx of order) {
      const cur = nodes[idx];
      // Evict nodes whose bottom + margin is strictly above cur.y
      let write = 0;
      for (let k = 0; k < active.length; k++) {
        const a = nodes[active[k]];
        if (a.y + a.height + margin > cur.y) {
          active[write++] = active[k];
        }
      }
      active.length = write;

      for (const aIdx of active) {
        const a = nodes[aIdx];
        const xOverlap = cur.x < a.x + a.width + margin && cur.x + cur.width + margin > a.x;
        const yOverlap = cur.y < a.y + a.height + margin && cur.y + cur.height + margin > a.y;
        if (xOverlap && yOverlap) {
          cur.y = a.y + a.height + margin;
          moved = true;
        }
      }
      active.push(idx);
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

  // Vertical-aware smart port routing when nodes sit in stacked layers with similar X
  const horizDist = Math.abs(from.x - to.x);
  if (horizDist < from.width * 0.45 && Math.abs(from.y - to.y) > 40) {
    const midX1 = from.x + from.width * 0.5;
    const midX2 = to.x + to.width * 0.5;
    const startY = from.y > to.y ? from.y : from.y + from.height;
    const endY = from.y > to.y ? to.y + to.height : to.y;
    const dy = Math.max(28, Math.abs(endY - startY) * 0.5);
    const c1y = from.y > to.y ? startY - dy : startY + dy;
    const c2y = from.y > to.y ? endY + dy : endY - dy;
    return `M ${midX1} ${startY} C ${midX1} ${c1y}, ${midX2} ${c2y}, ${midX2} ${endY}`;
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
