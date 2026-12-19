import { VENUE_FIXTURES, type FixturePoint } from "../map/venueFixtures.ts";
import type { Rule, Table, Unit } from "../planner/types.ts";

export interface TableCoords {
  id: string;
  x: number;
  y: number;
  capacity: number;
  wheelchair_spots: number;
  accessible?: boolean;
}

export function distanceMetres(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

export function distanceToMandap(table: Pick<TableCoords, "x" | "y">): number {
  return Number(
    distanceMetres(table.x, table.y, VENUE_FIXTURES.mandap.x, VENUE_FIXTURES.mandap.y).toFixed(1)
  );
}

export function nearestHeater(table: Pick<TableCoords, "x" | "y">): {
  heater: FixturePoint;
  distanceM: number;
} {
  let best = VENUE_FIXTURES.heaters[0];
  let bestDist = Infinity;
  for (const h of VENUE_FIXTURES.heaters) {
    const d = distanceMetres(table.x, table.y, h.x, h.y);
    if (d < bestDist) {
      bestDist = d;
      best = h;
    }
  }
  return { heater: best, distanceM: Number(bestDist.toFixed(1)) };
}

export function seatPosition(
  table: Pick<TableCoords, "x" | "y" | "capacity">,
  seatIndex: number
): { x: number; y: number; z: number } {
  const count = Math.max(1, table.capacity);
  const angle = (seatIndex / count) * Math.PI * 2;
  const radius = 1.25;
  return {
    x: table.x + Math.cos(angle) * radius,
    y: 1.05,
    z: table.y + Math.sin(angle) * radius,
  };
}

export function rulesAffectingTable(
  tableId: string,
  rules: Rule[],
  assignments: Array<[string, string]>,
  units: Unit[]
): string[] {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const unitsAtTable = new Set(
    assignments.filter(([, tid]) => tid === tableId).map(([uid]) => uid)
  );

  const descriptions: string[] = [];
  for (const rule of rules) {
    const touchesSeatedUnit = rule.unit_ids.some((uid) => unitsAtTable.has(uid));
    const isFixedHere = rule.type === "fixed_table" && rule.table_id === tableId;
    if (!touchesSeatedUnit && !isFixedHere) continue;

    const names = rule.unit_ids
      .map((uid) => unitById.get(uid)?.label ?? uid)
      .join(" & ");
    const tag = rule.hard ? "Hard" : "Soft";
    descriptions.push(`${tag} ${rule.type}: ${names}`);
  }
  return descriptions;
}

export function formatWheelchairSpots(table: Pick<Table, "wheelchair_spots"> & { accessible?: boolean }): string {
  const spots = table.wheelchair_spots ?? 0;
  return `Wheelchair spots: ${spots}`;
}

export function isTableDimmed(
  tableSide: string,
  sideFilter: "all" | "bride" | "groom"
): boolean {
  return sideFilter !== "all" && tableSide !== "shared" && tableSide !== sideFilter;
}

/** Display label for a table: stored guest-friendly label (e.g. "B4") or internal ID fallback. */
export function tableDisplayLabel(table: Pick<Table, "id" | "label">): string {
  return table.label ?? table.id;
}

/** Natural sort comparator for table display labels (e.g. A1..A11, B1..B11, or T01..T44). */
export function compareTableLabels(
  a: Pick<Table, "id" | "label">,
  b: Pick<Table, "id" | "label">
): number {
  return tableDisplayLabel(a).localeCompare(tableDisplayLabel(b), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

