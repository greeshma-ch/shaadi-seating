import { VENUE_FIXTURES, type AisleBand } from "../map/venueFixtures.ts";
import type { PathPoint } from "./pathfinder.ts";

export interface DirectionTable {
  label: string;
  x: number;
  y: number;
  wheelchair_spots: number;
  side: string;
}

export interface VenueAisleFixtures {
  aisles: ReadonlyArray<AisleBand>;
}

/**
 * Derive row number (1..totalRows, counting from the mandap) from the table label (e.g. "B4" -> 4)
 * or, if the label has no trailing row number, from sorted unique Y coordinates of all tables.
 */
function deriveRowInfo(
  table: DirectionTable,
  allTables: ReadonlyArray<DirectionTable>
): { row: number; totalRows: number } {
  const uniqueYs = [...new Set(allTables.map((t) => t.y))].sort((a, b) => a - b);
  const totalRows = Math.max(1, uniqueYs.length);
  const labelMatch = /^[A-D](\d+)$/i.exec(table.label.trim());
  if (labelMatch) {
    const parsed = Number(labelMatch[1]);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return { row: parsed, totalRows: Math.max(totalRows, parsed) };
    }
  }
  const idx = uniqueYs.findIndex((y) => Math.abs(y - table.y) < 0.01);
  return { row: idx >= 0 ? idx + 1 : 1, totalRows };
}

/**
 * Build plain-English walking directions from the main entrance facing the mandap.
 * Uses the shared venue fixtures (no hardcoded aisle centre) and the computed path.
 */
export function buildGuestDirections(params: {
  table: DirectionTable;
  allTables: ReadonlyArray<DirectionTable>;
  pathPoints: ReadonlyArray<PathPoint>;
  isWheelchair: boolean;
  fixtures?: VenueAisleFixtures;
}): string[] {
  const { table, allTables, pathPoints, isWheelchair } = params;
  const fixtures = params.fixtures ?? VENUE_FIXTURES;

  const centralAisle =
    fixtures.aisles.find((a) => a.id === "AISLE_BRIDE_WALK") ?? fixtures.aisles[0];
  const aisleCenterX = centralAisle
    ? (centralAisle.xMin + centralAisle.xMax) / 2
    : table.x;

  const sideText =
    table.x < aisleCenterX ? "left of the aisle" : "right of the aisle";

  const { row, totalRows } = deriveRowInfo(table, allTables);
  const rowText = `row ${row} of ${totalRows}, counting from the mandap; the entrance end is row ${totalRows}`;

  const crossAisle = fixtures.aisles.find((a) => a.id === "AISLE_CROSS");
  const crossesCrossAisle =
    Boolean(crossAisle) &&
    pathPoints.some(
      (p) =>
        p.y >= crossAisle!.yMin &&
        p.y <= crossAisle!.yMax
    );

  const lines: string[] = [
    `Walk down the centre aisle from the main entrance toward the mandap.`,
    `Table ${table.label} is on the ${sideText} (${rowText}).`,
  ];

  if (crossesCrossAisle && crossAisle && table.y < crossAisle.yMin) {
    lines.push("Continue past the cross aisle toward the mandap.");
  }

  if (isWheelchair) {
    lines.push("This route stays in the aisles.");
    lines.push(`Wheelchair spots at this table: ${table.wheelchair_spots}.`);
  }

  return lines;
}
