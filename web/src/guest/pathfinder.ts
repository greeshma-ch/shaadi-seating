import { VENUE_FIXTURES } from "../map/venueFixtures.ts";

export interface PathPoint {
  x: number;
  y: number;
}

export interface PathTable {
  id?: string;
  label?: string | null;
  x: number;
  y: number;
}

const GRID_X_MIN = -2.0;
const GRID_X_MAX = 23.0;
const GRID_Y_MIN = -1.0;
const GRID_Y_MAX = 48.0;
const STEP = 0.5;
const COLS = Math.round((GRID_X_MAX - GRID_X_MIN) / STEP) + 1; // 51
const ROWS = Math.round((GRID_Y_MAX - GRID_Y_MIN) / STEP) + 1; // 99

/** Table (0.85m) + chair ring (1.25m + 0.17m) + walking clearance = 1.65m */
export const TABLE_CLEARANCE_M = 1.65;
export const TABLE_BODY_RADIUS_M = 0.85;

function toGrid(x: number, y: number): [number, number] {
  const gx = Math.max(0, Math.min(COLS - 1, Math.round((x - GRID_X_MIN) / STEP)));
  const gy = Math.max(0, Math.min(ROWS - 1, Math.round((y - GRID_Y_MIN) / STEP)));
  return [gx, gy];
}

function toWorld(gx: number, gy: number): PathPoint {
  return {
    x: Number((GRID_X_MIN + gx * STEP).toFixed(2)),
    y: Number((GRID_Y_MIN + gy * STEP).toFixed(2)),
  };
}

function isInsideAisle(x: number, y: number): boolean {
  return VENUE_FIXTURES.aisles.some(
    (a) => x >= a.xMin && x <= a.xMax && y >= a.yMin && y <= a.yMax
  );
}

function isSameTable(a: PathTable, b: PathTable): boolean {
  if (a.id && b.id) return a.id === b.id;
  if (a.label && b.label) return a.label === b.label;
  return Math.hypot(a.x - b.x, a.y - b.y) < 0.1;
}

/**
 * Compute an obstacle-avoiding path from the main entrance (10.5, 47.0) to `targetTable`.
 * - Other tables and their chair clearance zones (1.65m) are blocked.
 * - `targetTable`'s own clearance zone is passable so the path can reach its edge (> 0.85m).
 * - In `wheelchairOnly` mode, movement is restricted to aisle bands until the final approach (<= 2.5m).
 */
export function findGuestPath(
  targetTable: PathTable,
  allTables: ReadonlyArray<PathTable>,
  wheelchairOnly = false
): PathPoint[] {
  const otherTables = allTables.filter((t) => !isSameTable(t, targetTable));
  const clearanceSq = TABLE_CLEARANCE_M * TABLE_CLEARANCE_M;
  const bodySq = TABLE_BODY_RADIUS_M * TABLE_BODY_RADIUS_M;

  const blocked = new Uint8Array(COLS * ROWS);
  for (let gy = 0; gy < ROWS; gy++) {
    const wy = GRID_Y_MIN + gy * STEP;
    for (let gx = 0; gx < COLS; gx++) {
      const wx = GRID_X_MIN + gx * STEP;
      const idx = gy * COLS + gx;

      // Target table's physical core is blocked, but its clearance zone is passable
      const dTargetSq = (wx - targetTable.x) ** 2 + (wy - targetTable.y) ** 2;
      if (dTargetSq <= bodySq) {
        blocked[idx] = 1;
        continue;
      }

      // All other tables + their chairs + clearance are blocked
      let hitsOther = false;
      for (const ot of otherTables) {
        if ((wx - ot.x) ** 2 + (wy - ot.y) ** 2 <= clearanceSq) {
          hitsOther = true;
          break;
        }
      }
      if (hitsOther) {
        blocked[idx] = 1;
        continue;
      }

      if (wheelchairOnly && !isInsideAisle(wx, wy) && dTargetSq > 2.5 * 2.5) {
        blocked[idx] = 1;
      }
    }
  }

  const [startGx, startGy] = toGrid(10.5, 47.0);
  blocked[startGy * COLS + startGx] = 0;

  // Pick goal cell on the side of targetTable facing the central aisle (x=10.5)
  const dirToAisle = targetTable.x < 10.5 ? 1 : -1;
  const approachCandidates: Array<[number, number]> = [
    [targetTable.x + dirToAisle * 1.5, targetTable.y],
    [targetTable.x, targetTable.y + 1.5],
    [targetTable.x, targetTable.y - 1.5],
    [targetTable.x - dirToAisle * 1.5, targetTable.y],
  ];
  let goalCell: [number, number] | null = null;
  for (const [cx, cy] of approachCandidates) {
    const [gx, gy] = toGrid(cx, cy);
    if (!blocked[gy * COLS + gx]) {
      goalCell = [gx, gy];
      break;
    }
  }
  if (!goalCell) return [];
  const [goalGx, goalGy] = goalCell;

  const total = COLS * ROWS;
  const gScore = new Float64Array(total).fill(Infinity);
  const fScore = new Float64Array(total).fill(Infinity);
  const cameFrom = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);

  const startIdx = startGy * COLS + startGx;
  const goalIdx = goalGy * COLS + goalGx;
  gScore[startIdx] = 0;
  fScore[startIdx] = Math.hypot(goalGx - startGx, goalGy - startGy);

  const open: number[] = [startIdx];
  const inOpen = new Uint8Array(total);
  inOpen[startIdx] = 1;

  const dirs: Array<[number, number, number]> = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [-1, -1, Math.SQRT2],
  ];

  while (open.length > 0) {
    let bestPos = 0;
    for (let i = 1; i < open.length; i++) {
      if (fScore[open[i]] < fScore[open[bestPos]]) bestPos = i;
    }
    const curr = open[bestPos];
    open[bestPos] = open[open.length - 1];
    open.pop();
    inOpen[curr] = 0;

    if (curr === goalIdx) {
      const raw: PathPoint[] = [];
      let p = curr;
      while (p !== -1) {
        const gx = p % COLS;
        const gy = Math.floor(p / COLS);
        raw.push(toWorld(gx, gy));
        p = cameFrom[p];
      }
      raw.reverse();
      return raw;
    }

    closed[curr] = 1;
    const cx = curr % COLS;
    const cy = Math.floor(curr / COLS);

    for (const [dx, dy, cost] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) continue;
      const nIdx = ny * COLS + nx;
      if (blocked[nIdx] || closed[nIdx]) continue;
      // Prevent diagonal corner cutting through blocked orthogonal cells
      if (dx !== 0 && dy !== 0) {
        if (blocked[cy * COLS + nx] || blocked[ny * COLS + cx]) continue;
      }
      const tentativeG = gScore[curr] + cost;
      if (tentativeG < gScore[nIdx]) {
        cameFrom[nIdx] = curr;
        gScore[nIdx] = tentativeG;
        fScore[nIdx] = tentativeG + Math.hypot(goalGx - nx, goalGy - ny);
        if (!inOpen[nIdx]) {
          open.push(nIdx);
          inOpen[nIdx] = 1;
        }
      }
    }
  }

  return [];
}
