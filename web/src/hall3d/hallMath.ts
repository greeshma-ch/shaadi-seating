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

function formatRuleFromViewpoint(
  rule: Rule,
  subjectId: string,
  unitById: Map<string, Pick<Unit, "id" | "label">>,
  assignmentByUnit: Map<string, string>,
  tableLabelById: Map<string, string>,
  subjectTableId?: string
): string {
  const isHard = Boolean(rule.hard);
  const otherIds = rule.unit_ids.filter((uid) => uid !== subjectId);
  const otherNames = otherIds
    .map((uid) => unitById.get(uid)?.label ?? "another family")
    .join(" & ");

  let core: string;
  switch (rule.type) {
    case "apart":
      core = `${isHard ? "Must sit apart from" : "Prefers to sit apart from"} ${otherNames}`;
      break;
    case "together":
      core = `${isHard ? "Must sit with" : "Prefers to sit with"} ${otherNames}`;
      break;
    case "near":
      core = `${isHard ? "Must be near" : "Prefers to be near"} ${otherNames} (within ${rule.max_distance_m ?? "?"} m)`;
      break;
    case "fixed_table":
      core = `${isHard ? "Must" : "Prefers"} · Reserved at this table`;
      break;
    case "avoid_draught":
      core = `${isHard ? "Must" : "Prefers"} · Kept away from draughty tables`;
      break;
    default:
      core = `${isHard ? "Must" : "Prefers"} · Seating constraint with ${otherNames}`;
  }

  if (rule.type === "apart" || rule.type === "together" || rule.type === "near") {
    const notes: string[] = [];
    for (const oid of otherIds) {
      const otherTid = assignmentByUnit.get(oid);
      if (subjectTableId && otherTid && otherTid === subjectTableId && rule.type === "apart") {
        notes.push("Conflict: both are seated here");
      } else if (otherTid && (!subjectTableId || otherTid !== subjectTableId)) {
        const lbl = tableLabelById.get(otherTid) ?? otherTid;
        notes.push(`(now at Table ${lbl})`);
      }
    }
    if (notes.length > 0) {
      core = `${core} ${notes.join(" ")}`;
    }
  }

  return core;
}

/** Shared plain-English rule summary for Rules panel and infeasible conflict messages. */
export function formatRuleSummary(
  rule: Rule,
  units: ReadonlyArray<Pick<Unit, "id" | "label">>,
  assignments: ReadonlyArray<[string, string]> = [],
  tables: ReadonlyArray<Pick<Table, "id" | "label">> = []
): string {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const assignmentByUnit = new Map(assignments);
  const tableLabelById = new Map(tables.map((t) => [t.id, tableDisplayLabel(t)]));

  const subjectId = rule.unit_ids[0] ?? "";
  const subjectName = unitById.get(subjectId)?.label ?? "Family";
  const subjectTid = assignmentByUnit.get(subjectId);
  const subjectWhere = subjectTid ? ` (Table ${tableLabelById.get(subjectTid) ?? subjectTid})` : "";
  const text = formatRuleFromViewpoint(
    rule,
    subjectId,
    unitById,
    assignmentByUnit,
    tableLabelById,
    subjectTid
  );
  return `${subjectName}${subjectWhere}: ${text}`;
}

export function rulesAffectingTable(
  tableId: string,
  rules: Rule[],
  assignments: Array<[string, string]>,
  units: Unit[],
  tables: ReadonlyArray<Pick<Table, "id" | "label">> = []
): string[] {
  const unitById = new Map(units.map((u) => [u.id, u]));
  const assignmentByUnit = new Map(assignments);
  const tableLabelById = new Map(tables.map((t) => [t.id, tableDisplayLabel(t)]));
  const seatedUnits = assignments
    .filter(([, tid]) => tid === tableId)
    .map(([uid]) => unitById.get(uid))
    .filter((u): u is Unit => Boolean(u));

  const descriptions: string[] = [];
  for (const unit of seatedUnits) {
    for (const rule of rules) {
      const touchesUnit = rule.unit_ids.includes(unit.id);
      const isFixedHere = rule.type === "fixed_table" && rule.table_id === tableId && touchesUnit;
      if (!touchesUnit && !isFixedHere) continue;

      const text = formatRuleFromViewpoint(
        rule,
        unit.id,
        unitById,
        assignmentByUnit,
        tableLabelById,
        tableId
      );
      descriptions.push(`${unit.label}: ${text}`);
    }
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

export interface FamilySearchResult {
  label: string;
  size: number;
  side: string;
  tableId: string;
  tableLabel: string;
}

export interface RuleUnitPick extends FamilySearchResult {
  unitId: string;
}

function rankFamilyMatches(
  query: string,
  units: ReadonlyArray<Pick<Unit, "id" | "label" | "size" | "side">>,
  assignments: ReadonlyArray<[string, string]>,
  tables: ReadonlyArray<Pick<Table, "id" | "label">>,
  limit = 8
): RuleUnitPick[] {
  const q = query.trim().slice(0, 40).toLowerCase();
  if (!q) return [];

  const tableById = new Map(tables.map((t) => [t.id, t]));
  const tableIdByUnit = new Map(assignments.map(([uid, tid]) => [uid, tid]));

  const ranked: Array<{ rank: number; result: RuleUnitPick }> = [];
  for (const unit of units) {
    const tid = tableIdByUnit.get(unit.id);
    if (!tid) continue;
    const table = tableById.get(tid);
    if (!table) continue;

    const labelLower = unit.label.toLowerCase();
    const words = labelLower.split(/[^a-z0-9]+/).filter(Boolean);

    let rank = -1;
    if (labelLower === q) {
      rank = 0;
    } else if (words.some((w) => w === q)) {
      rank = 1;
    } else if (labelLower.startsWith(q) || words.some((w) => w.startsWith(q))) {
      rank = 2;
    } else if (labelLower.includes(q)) {
      rank = 3;
    }
    if (rank < 0) continue;

    ranked.push({
      rank,
      result: {
        unitId: unit.id,
        label: unit.label,
        size: unit.size,
        side: unit.side,
        tableId: table.id,
        tableLabel: tableDisplayLabel(table),
      },
    });
  }

  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const byName = a.result.label.localeCompare(b.result.label, undefined, {
      sensitivity: "base",
    });
    if (byName !== 0) return byName;
    return a.result.tableLabel.localeCompare(b.result.tableLabel, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });

  return ranked.slice(0, limit).map((item) => item.result);
}

/**
 * Search seated families by label (plain text, case-insensitive, capped at 40 chars).
 * Ranks exact, whole-word, prefix, then substring matches.
 * Returns only label, size, side, and table identifiers — never guest codes or private fields.
 */
export function searchFamilies(
  query: string,
  units: ReadonlyArray<Pick<Unit, "id" | "label" | "size" | "side">>,
  assignments: ReadonlyArray<[string, string]>,
  tables: ReadonlyArray<Pick<Table, "id" | "label">>,
  limit = 8
): FamilySearchResult[] {
  return rankFamilyMatches(query, units, assignments, tables, limit).map(
    ({ label, size, side, tableId, tableLabel }) => ({ label, size, side, tableId, tableLabel })
  );
}

/** Search seated families for planner rule-building (includes internal `unitId`). */
export function searchUnitsForRule(
  query: string,
  units: ReadonlyArray<Pick<Unit, "id" | "label" | "size" | "side">>,
  assignments: ReadonlyArray<[string, string]>,
  tables: ReadonlyArray<Pick<Table, "id" | "label">>,
  limit = 8
): RuleUnitPick[] {
  return rankFamilyMatches(query, units, assignments, tables, limit);
}

export function formatSideBadge(side: string): string {
  if (side === "bride") return "Bride";
  if (side === "groom") return "Groom";
  return "Shared";
}

export function format3DTableLabel(
  table: Pick<Table, "id" | "label" | "side" | "wheelchair_spots" | "draught" | "capacity">,
  used: number,
  guestMode: boolean,
  isSelected: boolean
): string {
  const lbl = tableDisplayLabel(table);
  if (guestMode) {
    return isSelected ? `Your table · ${lbl}` : lbl;
  }
  const sharedTag = table.side === "shared" ? " · Shared" : "";
  return `${lbl} ${used}/${table.capacity}${sharedTag}${
    table.wheelchair_spots > 0 ? " ♿" : ""
  }${table.draught ? " 〰" : ""}`;
}

export function validateLateFamilySubmission(
  label: string,
  side: "" | "bride" | "groom" | "either"
): string | null {
  const trimmed = label.trim();
  if (!trimmed || trimmed.length > 40) {
    return "Family label must be 1 to 40 characters.";
  }
  if (!side) {
    return "Please choose a side (Bride, Groom, or Either).";
  }
  return null;
}

/**
 * Check whether at least one table on the requested side (including shared tables)
 * can fit a late family without moving any currently seated guests.
 */
export function canFitOnRequestedSideWithoutMoving(
  requestedSide: "bride" | "groom" | "shared",
  size: number,
  needs: ReadonlyArray<"wheelchair" | "elderly">,
  tables: ReadonlyArray<Table>,
  units: ReadonlyArray<Unit>,
  assignments: ReadonlyArray<[string, string]>,
  hardApartUnitIds: ReadonlyArray<string> = []
): boolean {
  if (requestedSide === "shared") return true;

  const unitById = new Map(units.map((u) => [u.id, u]));
  const usedSeats = new Map<string, number>();
  const usedWheelchair = new Map<string, number>();
  const blockedTables = new Set<string>();
  const apartSet = new Set(hardApartUnitIds);

  for (const [uid, tid] of assignments) {
    const u = unitById.get(uid);
    if (!u) continue;
    usedSeats.set(tid, (usedSeats.get(tid) ?? 0) + u.size);
    if (u.needs.includes("wheelchair")) {
      usedWheelchair.set(tid, (usedWheelchair.get(tid) ?? 0) + 1);
    }
    if (apartSet.has(uid)) {
      blockedTables.add(tid);
    }
  }

  for (const t of tables) {
    if (t.side !== requestedSide && t.side !== "shared") continue;
    if (blockedTables.has(t.id)) continue;
    if (needs.includes("elderly") && t.draught) continue;
    if (needs.includes("wheelchair") && t.wheelchair_spots - (usedWheelchair.get(t.id) ?? 0) < 1) {
      continue;
    }
    if (t.capacity - (usedSeats.get(t.id) ?? 0) >= size) {
      return true;
    }
  }
  return false;
}

