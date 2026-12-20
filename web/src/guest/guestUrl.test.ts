import assert from "node:assert/strict";
import test from "node:test";
import { consumeAndCleanGuestUrl, ensureCleanGuestUrl } from "./guestUrl.ts";

function makeMockEnv(initialSearch: string, pathname = "/") {
  const loc = { pathname, search: initialSearch };
  const calls: string[] = [];
  const hist = {
    replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
      const next = String(url ?? "");
      calls.push(next);
      const qIdx = next.indexOf("?");
      loc.search = qIdx >= 0 ? next.slice(qIdx) : "";
    },
  };
  return { loc, hist, calls };
}

test("consumeAndCleanGuestUrl strips code and event from URL immediately", () => {
  const { loc, hist, calls } = makeMockEnv("?guest=1&event=event-hall-v2&code=ab23cd45");
  const out = consumeAndCleanGuestUrl(loc, hist);
  assert.deepEqual(out, { eventId: "event-hall-v2", code: "AB23CD45", isSample: false });
  assert.equal(loc.search, "?guest=1");
  assert.deepEqual(calls, ["/?guest=1"]);
});

test("ensureCleanGuestUrl keeps ?guest=1 clean on typed code submission", () => {
  const { loc, hist, calls } = makeMockEnv("?guest=1&extra=1");
  ensureCleanGuestUrl(loc, hist);
  assert.equal(loc.search, "?guest=1");
  assert.deepEqual(calls, ["/?guest=1"]);
});

test("consumeAndCleanGuestUrl cleans invalid event and invalid code safely", () => {
  const { loc, hist, calls } = makeMockEnv("?guest=1&event=../../evil&code=bad!code");
  const out = consumeAndCleanGuestUrl(loc, hist);
  assert.equal(out.eventId, "event-hall-v2");
  assert.equal(out.code, "BAD!CODE");
  assert.equal(loc.search, "?guest=1");
  assert.deepEqual(calls, ["/?guest=1"]);
});
