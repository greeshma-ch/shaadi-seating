import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from "react";
import sampleData from "../data/sampleEvent.json";
import { FloorPlanSvg } from "../map/FloorPlanSvg";
import { checkInGuest, type CheckInResponse } from "../planner/api";
import type { EventOverview, Table, Unit } from "../planner/types";
import { findGuestPath } from "./pathfinder";

const Hall3DView = lazy(() => import("../hall3d/Hall3DView"));

const SAMPLE_OVERVIEW = sampleData as unknown as Omit<EventOverview, "units"> & {
  units: Array<Unit & { demoCode?: string }>;
};
const VALID_EVENT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/i;

export function GuestPage() {
  const [eventId, setEventId] = useState("event-hall-v2");
  const [codeInput, setCodeInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<CheckInResponse | null>(null);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [show3D, setShow3D] = useState(false);

  async function submitCode(rawCode: string, targetEventId: string) {
    const cleanCode = rawCode.trim().toUpperCase();
    if (!cleanCode) {
      setErrorMsg("Please enter the 8-character code from your invitation.");
      return;
    }

    setErrorMsg(null);
    setShow3D(false);

    // Bundled sample demo code works offline with zero API writes.
    if (cleanCode === "DEMO2026") {
      const demoUnit = SAMPLE_OVERVIEW.units.find((u) => u.demoCode === "DEMO2026");
      const assignedTid = demoUnit
        ? SAMPLE_OVERVIEW.plan?.assignments.find(([uid]) => uid === demoUnit.id)?.[1]
        : undefined;
      const demoTable = SAMPLE_OVERVIEW.tables.find((t) => t.id === assignedTid);
      if (demoUnit && demoTable) {
        setIsDemoMode(true);
        setResult({
          eventId: SAMPLE_OVERVIEW.eventId,
          unit: { label: demoUnit.label, size: demoUnit.size, needs: demoUnit.needs },
          table: {
            label: demoTable.label ?? demoTable.id,
            x: demoTable.x,
            y: demoTable.y,
            capacity: demoTable.capacity,
            wheelchair_spots: demoTable.wheelchair_spots,
            side: demoTable.side,
          },
          tables: SAMPLE_OVERVIEW.tables.map((t) => ({
            label: t.label ?? t.id,
            x: t.x,
            y: t.y,
            capacity: t.capacity,
            wheelchair_spots: t.wheelchair_spots,
            side: t.side,
          })),
        });
        return;
      }
    }

    setLoading(true);
    setIsDemoMode(false);
    try {
      const resp = await checkInGuest(targetEventId, cleanCode);
      setResult(resp);
    } catch (err) {
      setResult(null);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "We couldn't find that code. Please check your invitation card or ask an usher."
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlEvent = params.get("event")?.trim() ?? "";
    const urlCode = params.get("code")?.trim() ?? "";
    const safeEvent = VALID_EVENT_RE.test(urlEvent) ? urlEvent : "event-hall-v2";
    setEventId(safeEvent);

    // Strip code and event from the address bar so they do not linger in browser history.
    if (params.has("code") || params.has("event")) {
      window.history.replaceState(null, "", "?guest=1");
    }

    if (urlCode) {
      setCodeInput(urlCode.toUpperCase());
      void submitCode(urlCode, safeEvent);
    }
  }, []);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submitCode(codeInput, eventId);
  }

  const isWheelchair = Boolean(result?.unit.needs.includes("wheelchair"));
  const pathPoints = useMemo(() => {
    if (!result) return [];
    return findGuestPath(result.table, result.tables, isWheelchair);
  }, [result, isWheelchair]);

  const mapTables: Table[] = useMemo(() => {
    if (!result) return [];
    return result.tables.map((t) => ({
      id: t.label,
      label: t.label,
      x: t.x,
      y: t.y,
      capacity: t.capacity,
      wheelchair_spots: t.wheelchair_spots,
      warmth: 1,
      draught: false,
      side: t.side,
    }));
  }, [result]);

  const guestUnitOnly: Unit[] = useMemo(() => {
    if (!result) return [];
    return [
      {
        id: "GUEST_SELF",
        label: result.unit.label,
        size: result.unit.size,
        needs: result.unit.needs,
        side: "shared",
        status: "arrived",
      },
    ];
  }, [result]);

  const guestAssignmentOnly: Array<[string, string]> = useMemo(() => {
    if (!result) return [];
    return [["GUEST_SELF", result.table.label]];
  }, [result]);

  return (
    <div className="min-h-screen bg-[#FAF5EE] text-[#2E131B]">
      <header className="border-b border-[#E2D0BA] bg-[#5C162E] text-[#FAF5EE]">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-4">
          <div>
            <h1 className="font-serif text-xl font-bold tracking-wide">Shaadi Seating</h1>
            <p className="text-xs text-[#F2C777]">Guest check-in &amp; table directions</p>
          </div>
          {isDemoMode && (
            <span className="rounded-full bg-[#F2C777] px-2.5 py-0.5 text-xs font-semibold text-[#2D1606]">
              Sample Demo
            </span>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-4 py-5">
        <section className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm">
          <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex flex-1 flex-col gap-1 text-xs font-semibold text-[#5C162E]">
              Invitation code
              <input
                type="text"
                maxLength={12}
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder="Enter 8-character code (or DEMO2026)"
                autoComplete="off"
                className="min-h-[44px] rounded-lg border border-[#D4BFA8] bg-white px-3 text-base tracking-wider text-[#2E131B] uppercase focus:border-[#5C162E] focus:outline-none"
              />
            </label>
            <button
              type="submit"
              disabled={loading}
              className="min-h-[44px] rounded-lg bg-[#5C162E] px-5 text-sm font-semibold text-[#FAF5EE] hover:bg-[#741D3B] disabled:opacity-60"
            >
              {loading ? "Checking…" : "Find my table"}
            </button>
          </form>

          {errorMsg && (
            <p role="alert" className="mt-3 rounded-lg bg-[#FDF2F2] px-3 py-2 text-sm font-medium text-[#8B1E24]">
              {errorMsg}
            </p>
          )}
        </section>

        {result && (
          <section className="space-y-4 rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE2D0] pb-3">
              <div>
                <h2 className="font-serif text-lg font-bold text-[#5C162E]">
                  Welcome, {result.unit.label} ({result.unit.size}) → Table {result.table.label}
                </h2>
                <p className="text-xs text-[#6E4942]">
                  {isWheelchair
                    ? `Step-free aisle route · Wheelchair spots at this table: ${result.table.wheelchair_spots}`
                    : "Follow the highlighted path from the main entrance to your table."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShow3D((prev) => !prev)}
                className="min-h-[44px] rounded-lg border border-[#D4AF37] bg-[#FFF6E8] px-4 text-xs font-semibold text-[#5C162E]"
              >
                {show3D ? "Back to 2D path" : "Show me in 3D"}
              </button>
            </div>

            {show3D ? (
              <Suspense
                fallback={
                  <div className="p-6 text-center text-sm text-[#5C162E]">Loading 3D hall…</div>
                }
              >
                <Hall3DView
                  tables={mapTables}
                  units={guestUnitOnly}
                  rules={[]}
                  assignments={guestAssignmentOnly}
                  selectedTableId={result.table.label}
                  onSelectTable={() => {}}
                  focusRequest={{ tableId: result.table.label, seq: 1 }}
                  onFallbackTo2D={() => setShow3D(false)}
                />
              </Suspense>
            ) : (
              <FloorPlanSvg
                tables={mapTables}
                units={guestUnitOnly}
                assignments={guestAssignmentOnly}
                selectedTableId={result.table.label}
                onSelectTable={() => {}}
                pathPoints={pathPoints}
              />
            )}
          </section>
        )}
      </main>
    </div>
  );
}
