import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { VENUE_FIXTURES } from "../map/venueFixtures.ts";
import { findGuestPath, TABLE_BODY_RADIUS_M, TABLE_CLEARANCE_M } from "./pathfinder.ts";

function isInsideAnyAisle(x: number, y: number): boolean {
  return VENUE_FIXTURES.aisles.some(
    (a) => x >= a.xMin && x <= a.xMax && y >= a.yMin && y <= a.yMax
  );
}

test("all 44 tables are reachable from main entrance without crossing any other table, chair, or clearance zone", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  ) as { tables: Array<{ id: string; label?: string; x: number; y: number; wheelchair_spots: number }> };

  for (const target of sample.tables) {
    const path = findGuestPath(target, sample.tables, false);
    assert.ok(path.length >= 2, `Expected non-empty path to ${target.label ?? target.id}`);
    assert.equal(path[0].x, 10.5);
    assert.equal(path[0].y, 47.0);

    for (const pt of path) {
      assert.ok(
        Math.hypot(pt.x - target.x, pt.y - target.y) > TABLE_BODY_RADIUS_M,
        `Path to ${target.id} entered table body at (${pt.x}, ${pt.y})`
      );
      for (const other of sample.tables) {
        if (other.id === target.id) continue;
        assert.ok(
          Math.hypot(pt.x - other.x, pt.y - other.y) > TABLE_CLEARANCE_M,
          `Path to ${target.id} crossed clearance of ${other.id} at (${pt.x}, ${pt.y})`
        );
      }
    }
  }
});

test("wheelchair path reaches every accessible table through aisles only", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  ) as { tables: Array<{ id: string; label?: string; x: number; y: number; wheelchair_spots: number }> };

  const accessible = sample.tables.filter((t) => t.wheelchair_spots > 0);
  assert.ok(accessible.length > 0);

  for (const target of accessible) {
    const path = findGuestPath(target, sample.tables, true);
    assert.ok(path.length >= 2, `Expected wheelchair path to ${target.label ?? target.id}`);
    for (const pt of path) {
      const distToTarget = Math.hypot(pt.x - target.x, pt.y - target.y);
      if (distToTarget > 2.5) {
        assert.ok(
          isInsideAnyAisle(pt.x, pt.y),
          `Wheelchair path to ${target.id} left aisles at (${pt.x}, ${pt.y})`
        );
      }
    }
  }
});
