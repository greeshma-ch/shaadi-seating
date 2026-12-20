const VALID_EVENT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/i;

export interface LocationLike {
  pathname: string;
  search: string;
}

export interface HistoryLike {
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
}

/**
 * Ensure the browser address bar holds only `?guest=1` (no code or event query params).
 */
export function ensureCleanGuestUrl(loc: LocationLike, hist: HistoryLike): void {
  const params = new URLSearchParams(loc.search);
  if (params.has("code") || params.has("event") || loc.search !== "?guest=1") {
    hist.replaceState(null, "", `${loc.pathname || "/"}?guest=1`);
  }
}

/**
 * Read `event` and `code` from the URL once and immediately strip them via history.replaceState
 * before any network request or render.
 */
export function consumeAndCleanGuestUrl(
  loc: LocationLike,
  hist: HistoryLike
): { eventId: string; code: string; isSample: boolean } {
  const params = new URLSearchParams(loc.search);
  const rawEvent = params.get("event")?.trim() ?? "";
  const rawCode = params.get("code")?.trim().toUpperCase() ?? "";
  const isSample = params.get("sample") === "1";
  const eventId = VALID_EVENT_RE.test(rawEvent) ? rawEvent : "event-hall-v2";

  ensureCleanGuestUrl(loc, hist);
  return { eventId, code: rawCode, isSample };
}
