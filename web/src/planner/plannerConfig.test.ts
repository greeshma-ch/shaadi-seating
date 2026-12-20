import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PLANNER_EVENT_ID,
  EVENT_OPTIONS,
  getUnlockEventId,
  shouldShowEventSelector,
} from "./plannerConfig.ts";

test("unlocking selects event-hall-v2 and selector never offers event-42", () => {
  assert.equal(DEFAULT_PLANNER_EVENT_ID, "event-hall-v2");
  assert.equal(getUnlockEventId(), "event-hall-v2");
  assert.deepEqual([...EVENT_OPTIONS], ["event-hall-v2"]);
  assert.equal((EVENT_OPTIONS as readonly string[]).includes("event-42"), false);
  assert.equal(shouldShowEventSelector(EVENT_OPTIONS), false);
  assert.equal(shouldShowEventSelector(["event-hall-v2", "other"]), true);
});
