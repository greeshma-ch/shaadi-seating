import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { VENUE_FIXTURES } from "../map/venueFixtures.ts";
import {
  canFitOnRequestedSideWithoutMoving,
  compareTableLabels,
  distanceToMandap,
  format3DTableLabel,
  formatRuleSummary,
  formatSideBadge,
  formatWheelchairSpots,
  isTableDimmed,
  nearestHeater,
  rulesAffectingTable,
  searchFamilies,
  searchUnitsForRule,
  seatPosition,
  tableDisplayLabel,
  validateLateFamilySubmission,
} from "./hallMath.ts";

test("distanceToMandap computes Euclidean distance in metres to mandap fixture", () => {
  const d = distanceToMandap({ x: VENUE_FIXTURES.mandap.x + 3, y: VENUE_FIXTURES.mandap.y + 4 });
  assert.equal(d, 5.0);
});

test("nearestHeater finds closest heater fixture and exact distance", () => {
  const target = VENUE_FIXTURES.heaters[1];
  const res = nearestHeater({ x: target.x + 1.5, y: target.y + 2.0 });
  assert.equal(res.heater.id, target.id);
  assert.equal(res.distanceM, 2.5);
});

test("seatPosition places chairs on a 1.25m circle at eye height 1.05m", () => {
  const s0 = seatPosition({ x: 10, y: 20, capacity: 10 }, 0);
  assert.equal(s0.y, 1.05);
  assert.ok(Math.abs(s0.x - 11.25) < 1e-6);
  assert.ok(Math.abs(s0.z - 20) < 1e-6);
});

test("formatWheelchairSpots reports exact count without route guarantee", () => {
  assert.equal(formatWheelchairSpots({ wheelchair_spots: 2 }), "Wheelchair spots: 2");
  assert.equal(formatWheelchairSpots({ wheelchair_spots: 0 }), "Wheelchair spots: 0");
});

test("rulesAffectingTable returns only rules touching units at that table", () => {
  const out = rulesAffectingTable(
    "T01",
    [
      { id: "R1", type: "apart", unit_ids: ["U1", "U2"], hard: true },
      { id: "R2", type: "together", unit_ids: ["U3", "U4"], hard: false },
    ],
    [
      ["U1", "T01"],
      ["U2", "T02"],
      ["U3", "T03"],
    ],
    [
      { id: "U1", label: "Kapoor Party", size: 3, needs: [], side: "bride", status: "expected" },
      { id: "U2", label: "Mehta Party", size: 2, needs: [], side: "groom", status: "expected" },
    ]
  );
  assert.deepEqual(out, ["Kapoor Party: Must sit apart from Mehta Party (now at Table T02)"]);
});

test("no table or its chairs overlap any aisle band in sampleEvent", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  ) as { tables: Array<{ id: string; x: number; y: number }> };
  const clearance = 1.45; // table + chair radius in metres

  for (const t of sample.tables) {
    for (const aisle of VENUE_FIXTURES.aisles) {
      const overlapsX = t.x + clearance > aisle.xMin && t.x - clearance < aisle.xMax;
      const overlapsY = t.y + clearance > aisle.yMin && t.y - clearance < aisle.yMax;
      assert.equal(
        overlapsX && overlapsY,
        false,
        `Table ${t.id} (${t.x}, ${t.y}) overlaps ${aisle.id}`
      );
    }
  }
});

test("central aisle runs from main entrance to mandap front and heaters are outside aisles", () => {
  const central = VENUE_FIXTURES.aisles.find((a) => a.id === "AISLE_BRIDE_WALK");
  assert.ok(central, "Expected AISLE_BRIDE_WALK");
  assert.equal(central.xMax - central.xMin, 3.0);
  const mandapFrontY = VENUE_FIXTURES.mandap.y + VENUE_FIXTURES.mandap.depth / 2;
  const maxDoorY = Math.max(...VENUE_FIXTURES.doors.map((d) => d.y));
  assert.ok(central.yMin <= mandapFrontY + 0.01);
  assert.ok(central.yMax >= maxDoorY - 0.01);

  for (const h of VENUE_FIXTURES.heaters) {
    for (const aisle of VENUE_FIXTURES.aisles) {
      const inside = h.x >= aisle.xMin && h.x <= aisle.xMax && h.y >= aisle.yMin && h.y <= aisle.yMax;
      assert.equal(inside, false, `Heater ${h.id} (${h.x}, ${h.y}) is inside ${aisle.id}`);
    }
  }
});

test("side filter never dims tables on the selected side or shared tables", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  ) as { tables: Array<{ id: string; side: string }> };

  for (const filter of ["bride", "groom"] as const) {
    for (const t of sample.tables) {
      const dimmed = isTableDimmed(t.side, filter);
      if (t.side === filter || t.side === "shared") {
        assert.equal(dimmed, false, `Table ${t.id} (${t.side}) should not be dimmed under ${filter}`);
      } else {
        assert.equal(dimmed, true, `Table ${t.id} (${t.side}) should be dimmed under ${filter}`);
      }
    }
  }
});

test("sampleEvent has 44 unique ordered A1-D11 labels and fallback uses id for event-42", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  ) as { tables: Array<{ id: string; label?: string | null; x: number; y: number }> };

  const labels = sample.tables.map((t) => tableDisplayLabel(t));
  assert.equal(new Set(labels).size, 44);
  for (const t of sample.tables) {
    assert.ok(t.label && /^[A-D](?:[1-9]|1[01])$/.test(t.label), `Bad label on ${t.id}: ${t.label}`);
  }

  // Row order A -> D and column order 1 -> 11
  const byY = new Map<number, typeof sample.tables>();
  const byX = new Map<number, typeof sample.tables>();
  for (const t of sample.tables) {
    byY.set(t.y, [...(byY.get(t.y) ?? []), t]);
    byX.set(t.x, [...(byX.get(t.x) ?? []), t]);
  }
  for (const row of byY.values()) {
    const ordered = [...row].sort((a, b) => a.x - b.x);
    assert.deepEqual(ordered.map((t) => t.label![0]), ["A", "B", "C", "D"]);
  }
  for (const col of byX.values()) {
    const ordered = [...col].sort((a, b) => a.y - b.y);
    assert.deepEqual(
      ordered.map((t) => Number(t.label!.slice(1))),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
    );
  }

  // Fallback for event-42 (no label field) keeps internal IDs
  assert.equal(tableDisplayLabel({ id: "T01" }), "T01");
  assert.equal(tableDisplayLabel({ id: "T42", label: null }), "T42");

  // Natural sort order puts A2 before A10
  const sorted = [...sample.tables].sort(compareTableLabels).map((t) => t.label);
  assert.equal(sorted[0], "A1");
  assert.equal(sorted[1], "A2");
  assert.equal(sorted[10], "A11");
  assert.equal(sorted[43], "D11");
});

test("searchFamilies ranks whole-word, prefix, then substring, handles duplicates, and returns only label, size, and table", () => {
  const tables = [
    { id: "T01", label: "B4" },
    { id: "T02", label: "B3" },
    { id: "T03", label: null },
  ];
  const units = [
    { id: "U1", label: "Patel Family", size: 4, code: "SECRET1", side: "bride", needs: ["elderly"], status: "arrived" },
    { id: "U2", label: "Patelstein", size: 2, code: "SECRET2", side: "groom", needs: [], status: "expected" },
    { id: "U3", label: "Subpatel", size: 3, code: "SECRET3", side: "shared", needs: [], status: "expected" },
    { id: "U4", label: "Patel", size: 5, code: "SECRET4", side: "bride", needs: [], status: "expected" },
    { id: "U5", label: "Patel", size: 2, code: "SECRET5", side: "groom", needs: [], status: "expected" },
  ];
  const assignments: Array<[string, string]> = [
    ["U1", "T02"],
    ["U2", "T01"],
    ["U3", "T03"],
    ["U4", "T01"],
    ["U5", "T02"],
  ];

  const results = searchFamilies("  patel  ", units, assignments, tables);
  assert.equal(results.length, 5);
  // Whole-word "Patel" (exact/word) comes before prefix "Patelstein", then substring "Grand Patel"
  // "Patel" (B4, size 5) and "Patel" (B3, size 2) both appear and are sorted by tableLabel (B3 before B4)
  assert.equal(results[0].label, "Patel");
  assert.equal(results[0].tableLabel, "B3");
  assert.equal(results[1].label, "Patel");
  assert.equal(results[1].tableLabel, "B4");
  assert.equal(results[2].label, "Patel Family");
  assert.equal(results[3].label, "Patelstein");
  assert.equal(results[4].label, "Subpatel");
  assert.equal(results[4].tableLabel, "T03"); // fallback to ID when label is null

  // Never returns anything other than label, size, side, tableId, tableLabel (no guest codes, needs, etc.)
  for (const r of results) {
    assert.deepEqual(Object.keys(r).sort(), ["label", "side", "size", "tableId", "tableLabel"]);
    assert.equal("code" in r, false);
  }

  // Regex metacharacters are treated as plain text
  assert.deepEqual(searchFamilies(".*", units, assignments, tables), []);
  // Empty / whitespace query returns []
  assert.deepEqual(searchFamilies("   ", units, assignments, tables), []);
  // Over 40 chars is capped cleanly
  const longQuery = "Patel" + "x".repeat(50);
  assert.deepEqual(searchFamilies(longQuery, units, assignments, tables), []);

  // searchUnitsForRule returns unitId for rule-building without leaking codes
  const picks = searchUnitsForRule("patel", units, assignments, tables);
  assert.equal(picks[0].unitId, "U5");
  assert.equal("code" in picks[0], false);
});

test("rulesAffectingTable and formatRuleSummary use plain English, Must/Prefers, now-at table, and conflict flag", () => {
  const tables = [
    { id: "T01", label: "B4" },
    { id: "T02", label: "C2" },
  ];
  const units = [
    { id: "U_A", label: "Patel", size: 4, needs: [], side: "bride", status: "expected" as const },
    { id: "U_B", label: "Sharma", size: 3, needs: [], side: "groom", status: "expected" as const },
    { id: "U_C", label: "Mehta", size: 2, needs: ["elderly" as const], side: "bride", status: "expected" as const },
  ];
  const assignments: Array<[string, string]> = [
    ["U_A", "T01"],
    ["U_B", "T02"],
    ["U_C", "T01"],
  ];

  const rules = [
    { id: "R1", type: "apart" as const, unit_ids: ["U_A", "U_B"], hard: true },
    { id: "R2", type: "apart" as const, unit_ids: ["U_A", "U_C"], hard: false },
    { id: "R3", type: "together" as const, unit_ids: ["U_A", "U_B"], hard: false },
    { id: "R4", type: "near" as const, unit_ids: ["U_A", "U_B"], hard: true, max_distance_m: 6 },
    { id: "R5", type: "fixed_table" as const, unit_ids: ["U_A"], hard: true, table_id: "T01" },
    { id: "R6", type: "avoid_draught" as const, unit_ids: ["U_C"], hard: true },
  ];

  const tableLines = rulesAffectingTable("T01", rules, assignments, units, tables);
  // Patel (U_A) and Mehta (U_C) are at T01
  assert.ok(tableLines.some((l) => l === "Patel: Must sit apart from Sharma (now at Table C2)"));
  assert.ok(tableLines.some((l) => l === "Patel: Prefers to sit apart from Mehta Conflict: both are seated here"));
  assert.ok(tableLines.some((l) => l === "Patel: Prefers to sit with Sharma (now at Table C2)"));
  assert.ok(tableLines.some((l) => l === "Patel: Must be near Sharma (within 6 m) (now at Table C2)"));
  assert.ok(tableLines.some((l) => l === "Patel: Must · Reserved at this table"));
  assert.ok(tableLines.some((l) => l === "Mehta: Must · Kept away from draughty tables"));

  // Check formatRuleSummary and verify no unit IDs or snake_case type names appear anywhere
  const allTexts = [
    ...tableLines,
    ...rules.map((r) => formatRuleSummary(r, units, assignments, tables)),
  ];
  for (const text of allTexts) {
    assert.equal(/U_A|U_B|U_C/.test(text), false, `Unit ID leaked in: ${text}`);
    assert.equal(/fixed_table|avoid_draught|max_distance_m/.test(text), false, `snake_case leaked in: ${text}`);
    assert.ok(text.includes("Must") || text.includes("Prefers"), `Missing Must/Prefers marker in: ${text}`);
  }
});

test("canFitOnRequestedSideWithoutMoving checks free seats, draught/wheelchair, shared tables, and formatSideBadge", () => {
  assert.equal(formatSideBadge("bride"), "Bride");
  assert.equal(formatSideBadge("groom"), "Groom");
  assert.equal(formatSideBadge("shared"), "Shared");

  const tables = [
    { id: "T1", label: "A1", x: 3, y: 2, capacity: 10, wheelchair_spots: 0, warmth: 1, draught: true, side: "bride" },
    { id: "T2", label: "C1", x: 14, y: 2, capacity: 10, wheelchair_spots: 1, warmth: 1, draught: false, side: "groom" },
  ];
  const units = [
    { id: "U1", label: "Seated", size: 6, needs: [], side: "bride", status: "expected" as const },
  ];
  const assignments: Array<[string, string]> = [["U1", "T1"]];

  // Size 4 non-elderly fits on bride side (10 - 6 = 4)
  assert.equal(canFitOnRequestedSideWithoutMoving("bride", 4, [], tables, units, assignments), true);
  // Size 5 does NOT fit on bride side without moving guests
  assert.equal(canFitOnRequestedSideWithoutMoving("bride", 5, [], tables, units, assignments), false);
  // Elderly needs non-draughty table, and T1 is draughty -> false
  assert.equal(canFitOnRequestedSideWithoutMoving("bride", 2, ["elderly"], tables, units, assignments), false);
  // "shared" ("either") accepts any side
  assert.equal(canFitOnRequestedSideWithoutMoving("shared", 5, [], tables, units, assignments), true);

  // Late family validation blocks missing side and allows valid side
  assert.equal(validateLateFamilySubmission("Late family 1", ""), "Please choose a side (Bride, Groom, or Either).");
  assert.equal(validateLateFamilySubmission("Late family 1", "bride"), null);
  assert.equal(validateLateFamilySubmission("Late family 1", "either"), null);
});

test("format3DTableLabel hides counts, needs, and family names in guestMode", () => {
  const tbl = {
    id: "T14",
    label: "B8",
    side: "bride" as const,
    wheelchair_spots: 2,
    draught: true,
    capacity: 10,
  };
  const selectedLabel = format3DTableLabel(tbl, 7, true, true);
  assert.equal(selectedLabel, "Your table · B8");
  assert.doesNotMatch(selectedLabel, /\d+\s*\//);
  assert.doesNotMatch(selectedLabel, /bride|groom|wheelchair|draught/i);

  const otherLabel = format3DTableLabel(tbl, 7, true, false);
  assert.equal(otherLabel, "B8");
  assert.doesNotMatch(otherLabel, /\d+\s*\//);

  const plannerLabel = format3DTableLabel(tbl, 7, false, false);
  assert.match(plannerLabel, /7\/10/);
});

