import { VENUE_FIXTURES } from "../map/venueFixtures.ts";
import type { CheckInResponse } from "../planner/api.ts";
import type { EventOverview, Table, Unit } from "../planner/types.ts";

export const DEMO_CODES = [
  "DEMO2026",
  "DEMOMELA",
  "DEMOBARAAT",
  "DEMOCALM",
  "DEMOWHEEL",
] as const;

export type DemoCode = (typeof DEMO_CODES)[number];

type SampleUnit = Unit & { demoCode?: string };
type SampleData = Omit<EventOverview, "units"> & { units: SampleUnit[] };

function tableRow(table: Table): number {
  const m = /^[A-D](\d+)$/i.exec(table.label ?? "");
  return m ? Number(m[1]) : 0;
}

/**
 * Pick 5 distinct families & tables from the bundled sample data by their attributes
 * (no hand-edited labels), ensuring each demo code shows a different table and path.
 */
export function buildBundledDemoMap(sample: SampleData): Record<DemoCode, { unit: SampleUnit; table: Table }> {
  const tableById = new Map(sample.tables.map((t) => [t.id, t]));
  const assignByUnit = new Map(sample.plan?.assignments ?? []);
  const centralAisle = VENUE_FIXTURES.aisles.find((a) => a.id === "AISLE_BRIDE_WALK");
  const aisleCenterX = centralAisle ? (centralAisle.xMin + centralAisle.xMax) / 2 : 10.5;

  const seated = sample.units
    .map((u) => {
      const tid = assignByUnit.get(u.id);
      const t = tid ? tableById.get(tid) : undefined;
      return t ? { unit: u, table: t } : null;
    })
    .filter((item): item is { unit: SampleUnit; table: Table } => Boolean(item));

  const usedTables = new Set<string>();
  const pick = (pred: (u: SampleUnit, t: Table) => boolean) => {
    const found = seated.find(({ unit, table }) => !usedTables.has(table.id) && pred(unit, table));
    if (!found) {
      throw new Error("Could not find matching demo family in bundled sampleEvent.json");
    }
    usedTables.add(found.table.id);
    return found;
  };

  return {
    // Non-elderly, non-wheelchair, left of aisle, mid-hall
    DEMO2026: pick(
      (u, t) =>
        u.needs.length === 0 &&
        t.x < aisleCenterX &&
        tableRow(t) >= 4 &&
        tableRow(t) <= 8
    ),
    // Large non-elderly, non-wheelchair family right of aisle near entrance end
    DEMOMELA: pick(
      (u, t) =>
        u.needs.length === 0 &&
        u.size >= 5 &&
        t.x > aisleCenterX &&
        tableRow(t) >= 8
    ),
    // Small non-elderly, non-wheelchair family near the mandap
    DEMOBARAAT: pick(
      (u, t) => u.needs.length === 0 && u.size <= 3 && tableRow(t) <= 3
    ),
    // Elderly family (calm captions)
    DEMOCALM: pick(
      (u) => u.needs.includes("elderly") && !u.needs.includes("wheelchair")
    ),
    // Wheelchair family at an accessible table (calm captions + aisle-only route)
    DEMOWHEEL: pick(
      (u, t) => u.needs.includes("wheelchair") && t.wheelchair_spots > 0
    ),
  };
}

export function resolveBundledDemoCode(
  rawCode: string,
  sample: SampleData
): CheckInResponse | null {
  const upper = rawCode.trim().toUpperCase() as DemoCode;
  if (!DEMO_CODES.includes(upper)) return null;
  const demoMap = buildBundledDemoMap(sample);
  const entry = demoMap[upper];
  if (!entry) return null;

  return {
    eventId: sample.eventId,
    unit: {
      label: entry.unit.label,
      size: entry.unit.size,
      needs: entry.unit.needs,
    },
    table: {
      label: entry.table.label ?? entry.table.id,
      x: entry.table.x,
      y: entry.table.y,
      capacity: entry.table.capacity,
      wheelchair_spots: entry.table.wheelchair_spots,
      side: entry.table.side,
    },
    tables: sample.tables.map((t) => ({
      label: t.label ?? t.id,
      x: t.x,
      y: t.y,
      capacity: t.capacity,
      wheelchair_spots: t.wheelchair_spots,
      side: t.side,
    })),
  };
}

/**
 * Return up to `maxCount` (default 9) labels of other families seated at the same table
 * in the bundled sample plan (labels only, excluding the guest's own family).
 */
export function getSampleTableMates(
  rawCode: string,
  sample: SampleData,
  maxCount = 9
): string[] {
  const upper = rawCode.trim().toUpperCase() as DemoCode;
  if (!DEMO_CODES.includes(upper)) return [];
  const demoMap = buildBundledDemoMap(sample);
  const entry = demoMap[upper];
  if (!entry) return [];

  const unitById = new Map(sample.units.map((u) => [u.id, u]));
  const mates: string[] = [];
  for (const [uid, tid] of sample.plan?.assignments ?? []) {
    if (tid !== entry.table.id || uid === entry.unit.id) continue;
    const u = unitById.get(uid);
    if (u) mates.push(u.label);
    if (mates.length >= maxCount) break;
  }
  return mates;
}
