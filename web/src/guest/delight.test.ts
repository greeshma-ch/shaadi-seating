import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CALM_CAPTIONS,
  PLAYFUL_CAPTIONS,
  selectGuestCaption,
  splitCaptionEmojiParts,
} from "./captions.ts";
import { buildBundledDemoMap, DEMO_CODES, getSampleTableMates, resolveBundledDemoCode } from "./demoCodes.ts";
import { buildGuestDirections } from "./directions.ts";
import { findGuestPath } from "./pathfinder.ts";
import {
  createConfettiParticles,
  getNextTrapElement,
  MAX_CONFETTI_DURATION_MS,
  MAX_CONFETTI_PARTICLES,
  updateSlowFrameStreak,
} from "./delightUtils.ts";

const ALLOWED_EMOJIS = new Set(["🌸", "🌼", "💐", "🌺"]);

test("caption bank meets length, {table}, plain-text, and flower-emoji rules", () => {
  assert.equal(PLAYFUL_CAPTIONS.length, 12);
  assert.equal(CALM_CAPTIONS.length, 3);

  for (const c of [...PLAYFUL_CAPTIONS, ...CALM_CAPTIONS]) {
    assert.ok(c.includes("{table}"), `Missing {table} in: ${c}`);
    assert.ok(c.length <= 90, `Caption exceeds 90 chars (${c.length}): ${c}`);
    assert.equal(/[<>]/.test(c), false, `Markup found in: ${c}`);
    assert.equal(/https?:\/\/|www\./i.test(c), false, `Link found in: ${c}`);

    // Only flower emojis allowed
    const nonAscii = [...c].filter((ch) => ch.codePointAt(0)! > 127);
    for (const ch of nonAscii) {
      assert.ok(ALLOWED_EMOJIS.has(ch), `Disallowed non-ASCII/emoji '${ch}' in: ${c}`);
    }

    // Emoji splitting works cleanly for screen readers
    const parts = splitCaptionEmojiParts(c.replace("{table}", "B4"));
    const reconstructed = parts.map((p) => p.text).join("");
    assert.equal(reconstructed, c.replace("{table}", "B4"));
  }
});

test("elderly and wheelchair families only receive calm captions; demo is deterministic and live caches per session", () => {
  const renderedCalm = new Set(CALM_CAPTIONS.map((c) => c.replace("{table}", "B4")));
  for (const need of ["elderly", "wheelchair"]) {
    for (let i = 0; i < 30; i++) {
      const picked = selectGuestCaption({
        tableLabel: "B4",
        needs: [need],
        isDemo: false,
      });
      assert.ok(renderedCalm.has(picked), `Non-calm caption picked for ${need}: ${picked}`);
    }
  }

  // Deterministic demo mode
  const d1 = selectGuestCaption({ tableLabel: "B4", needs: [], isDemo: true });
  const d2 = selectGuestCaption({ tableLabel: "B4", needs: [], isDemo: true });
  assert.equal(d1, d2);

  // Live session cache returns same caption on repeat scan
  const cache = new Map<string, string>();
  const l1 = selectGuestCaption({
    tableLabel: "C3",
    needs: [],
    isDemo: false,
    sessionKey: "event-hall-v2:C3",
    sessionCache: cache,
  });
  const l2 = selectGuestCaption({
    tableLabel: "C3",
    needs: [],
    isDemo: false,
    sessionKey: "event-hall-v2:C3",
    sessionCache: cache,
  });
  assert.equal(l1, l2);
});

test("buildGuestDirections covers left, right, first/last row, cross aisle, shared tables, wheelchair, and shifted fixtures", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  ) as {
    tables: Array<{
      id: string;
      label: string;
      x: number;
      y: number;
      wheelchair_spots: number;
      side: string;
    }>;
  };

  const findT = (lbl: string) => sample.tables.find((t) => t.label === lbl)!;

  // First row left (A1) & shared left (B1)
  const a1 = findT("A1");
  const a1Lines = buildGuestDirections({
    table: a1,
    allTables: sample.tables,
    pathPoints: findGuestPath(a1, sample.tables, false),
    isWheelchair: false,
  });
  assert.ok(a1Lines.some((l) => l.includes("left of the aisle") && l.includes("row 1 of 11, counting from the mandap; the entrance end is row 11")));
  assert.ok(a1Lines.some((l) => l.includes("past the cross aisle")));

  // Last row right (D11) & shared right (C9)
  const d11 = findT("D11");
  const d11Lines = buildGuestDirections({
    table: d11,
    allTables: sample.tables,
    pathPoints: findGuestPath(d11, sample.tables, false),
    isWheelchair: false,
  });
  assert.ok(d11Lines.some((l) => l.includes("right of the aisle") && l.includes("row 11 of 11")));

  const c9 = findT("C9");
  const c9Lines = buildGuestDirections({
    table: c9,
    allTables: sample.tables,
    pathPoints: findGuestPath(c9, sample.tables, true),
    isWheelchair: true,
  });
  assert.ok(c9Lines.some((l) => l.includes("right of the aisle") && l.includes("row 9 of 11")));
  assert.ok(c9Lines.some((l) => l === "This route stays in the aisles."));
  assert.ok(c9Lines.some((l) => l === `Wheelchair spots at this table: ${c9.wheelchair_spots}.`));

  // Table on cross aisle border (B5 at y=18, past cross aisle y=20..22)
  const b5 = findT("B5");
  const b5Lines = buildGuestDirections({
    table: b5,
    allTables: sample.tables,
    pathPoints: findGuestPath(b5, sample.tables, false),
    isWheelchair: false,
  });
  assert.ok(b5Lines.some((l) => l.includes("row 5 of 11") && l.includes("left of the aisle")));

  // Shifted aisle fixture changes C9 (x=14) from right to left of the aisle
  const shiftedLines = buildGuestDirections({
    table: c9,
    allTables: sample.tables,
    pathPoints: [],
    isWheelchair: false,
    fixtures: {
      aisles: [{ id: "AISLE_BRIDE_WALK", xMin: 16, xMax: 19, yMin: 0, yMax: 47 }],
    },
  });
  assert.ok(shiftedLines.some((l) => l.includes("left of the aisle")));
});

test("confetti respects 60-particle cap, <2.5s duration, 3-slow-frame abort, and focus trap wraps Tab/Shift+Tab", () => {
  assert.ok(MAX_CONFETTI_DURATION_MS < 2500);
  const particles = createConfettiParticles(360, 740, 200);
  assert.equal(particles.length, MAX_CONFETTI_PARTICLES);

  let streak = 0;
  let r = updateSlowFrameStreak(streak, 45);
  assert.equal(r.abort, false);
  r = updateSlowFrameStreak(r.nextStreak, 45);
  assert.equal(r.abort, false);
  r = updateSlowFrameStreak(r.nextStreak, 20); // fast frame resets streak
  assert.equal(r.nextStreak, 0);
  r = updateSlowFrameStreak(r.nextStreak, 45);
  r = updateSlowFrameStreak(r.nextStreak, 45);
  r = updateSlowFrameStreak(r.nextStreak, 45);
  assert.equal(r.abort, true);

  const items = ["btn1", "btn2", "btn3"];
  assert.equal(getNextTrapElement(items, "btn3", false), "btn1");
  assert.equal(getNextTrapElement(items, "btn1", true), "btn3");
  assert.equal(getNextTrapElement(items, "btn2", false), "btn3");
});

test("all 5 bundled demo codes map to distinct tables, paths, caption groups, and contain non-real-code chars", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  );
  const seenTables = new Set<string>();
  const seenPaths = new Set<string>();

  for (const code of DEMO_CODES) {
    assert.ok(/[0O1IL]/.test(code), `${code} must contain a char excluded from real codes (0/O/1/I/L)`);
    const resp = resolveBundledDemoCode(code, sample);
    assert.ok(resp, `Expected resolution for ${code}`);
    assert.equal(seenTables.has(resp.table.label), false, `Duplicate table for ${code}`);
    seenTables.add(resp.table.label);

    const isWheelchair = resp.unit.needs.includes("wheelchair");
    const path = findGuestPath(resp.table, resp.tables, isWheelchair);
    assert.ok(path.length >= 2);
    const pathSig = path.map((p) => `${p.x},${p.y}`).join(";");
    assert.equal(seenPaths.has(pathSig), false, `Duplicate path for ${code}`);
    seenPaths.add(pathSig);

    const cap = selectGuestCaption({
      tableLabel: resp.table.label,
      needs: resp.unit.needs,
      isDemo: true,
    });
    const isCalmCode = code === "DEMOCALM" || code === "DEMOWHEEL";
    const expectedBank = isCalmCode ? CALM_CAPTIONS : PLAYFUL_CAPTIONS;
    assert.ok(
      expectedBank.some((tmpl) => tmpl.replace("{table}", resp.table.label) === cap),
      `Caption for ${code} came from wrong bank: ${cap}`
    );

    const dirs = buildGuestDirections({
      table: resp.table,
      allTables: resp.tables,
      pathPoints: path,
      isWheelchair,
    });
    if (isWheelchair) {
      assert.ok(dirs.some((d) => d === "This route stays in the aisles."));
      assert.ok(dirs.some((d) => d.startsWith("Wheelchair spots at this table:")));
    }
  }
});

test("getSampleTableMates returns labels only, excludes guest family, and caps at 9", () => {
  const sample = JSON.parse(
    readFileSync(new URL("../data/sampleEvent.json", import.meta.url), "utf-8")
  );
  for (const code of DEMO_CODES) {
    const resolved = resolveBundledDemoCode(code, sample);
    assert.ok(resolved);
    const mates = getSampleTableMates(code, sample);
    assert.ok(mates.length >= 1 && mates.length <= 9, `${code} expected 1..9 mates, got ${mates.length}`);
    assert.ok(!mates.includes(resolved.unit.label), `${code} must exclude own family label`);
    for (const m of mates) {
      assert.equal(typeof m, "string");
      assert.ok(m.length > 0);
    }
  }

  assert.deepEqual(getSampleTableMates("UNKNOWN9", sample), []);

  // Synthetic cap check with 12 table-mates
  const syntheticSample = structuredClone(sample);
  const firstDemo = buildBundledDemoMap(syntheticSample).DEMO2026;
  const targetTableId = firstDemo.table.id;
  syntheticSample.plan.assignments = syntheticSample.plan.assignments.filter(([, tid]) => tid !== targetTableId);
  syntheticSample.plan.assignments.push([firstDemo.unit.id, targetTableId]);
  for (let i = 1; i <= 12; i++) {
    const uid = `U_SYNTH_${i}`;
    syntheticSample.units.push({
      id: uid,
      label: `Synth Family ${i}`,
      size: 1,
      side: "shared",
      needs: [],
      status: "expected",
    });
    syntheticSample.plan.assignments.push([uid, targetTableId]);
  }
  const capped = getSampleTableMates("DEMO2026", syntheticSample);
  assert.equal(capped.length, 9);
  assert.ok(!capped.includes(firstDemo.unit.label));
});
