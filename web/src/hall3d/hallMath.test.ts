import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { VENUE_FIXTURES } from "../map/venueFixtures.ts";
import {
  compareTableLabels,
  distanceToMandap,
  formatWheelchairSpots,
  isTableDimmed,
  nearestHeater,
  rulesAffectingTable,
  seatPosition,
  tableDisplayLabel,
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
  assert.deepEqual(out, ["Hard apart: Kapoor Party & Mehta Party"]);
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

