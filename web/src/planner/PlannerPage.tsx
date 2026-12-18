import { useState, type FormEvent } from "react";
import sampleData from "../data/sampleEvent.json";
import { FloorPlanSvg } from "../map/FloorPlanSvg";
import {
  fetchOverview,
  formatConflictPlainEnglish,
  pollSolveStatus,
  startSolve,
  UnauthorizedError,
} from "./api";
import type { EventOverview, SolveStatusResponse } from "./types";

const SAMPLE_OVERVIEW = sampleData as unknown as EventOverview;
const DEFAULT_EVENT_ID = SAMPLE_OVERVIEW.eventId;

export function PlannerPage() {
  const [passcode, setPasscode] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);

  const [overview, setOverview] = useState<EventOverview>(SAMPLE_OVERVIEW);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(
    SAMPLE_OVERVIEW.tables[0]?.id ?? null
  );

  const [solving, setSolving] = useState(false);
  const [solveResult, setSolveResult] = useState<SolveStatusResponse | null>(null);
  const [solveError, setSolveError] = useState<string | null>(null);

  const isUnlocked = passcode !== null;

  async function handleUnlock(e: FormEvent) {
    e.preventDefault();
    const candidate = passcodeInput.trim();
    if (!candidate) {
      setAuthError("Enter the planner passcode");
      return;
    }
    setUnlocking(true);
    setAuthError(null);
    try {
      const liveOverview = await fetchOverview(DEFAULT_EVENT_ID, candidate);
      setPasscode(candidate);
      setPasscodeInput("");
      setOverview(liveOverview);
      setSolveResult(null);
      setSolveError(null);
    } catch (err) {
      // Leave screen in sample mode on wrong passcode; never log or echo passcode.
      if (err instanceof UnauthorizedError) {
        setAuthError("Incorrect passcode");
      } else {
        setAuthError(err instanceof Error ? err.message : "Could not unlock");
      }
      setPasscode(null);
      setOverview(SAMPLE_OVERVIEW);
    } finally {
      setUnlocking(false);
    }
  }

  function handleLock() {
    setPasscode(null);
    setPasscodeInput("");
    setAuthError(null);
    setOverview(SAMPLE_OVERVIEW);
    setSolveResult(null);
    setSolveError(null);
  }

  async function handleSolve() {
    if (!passcode) return;
    setSolving(true);
    setSolveError(null);
    setSolveResult(null);
    try {
      const { runId } = await startSolve(overview.eventId, passcode);
      while (true) {
        const status = await pollSolveStatus(overview.eventId, runId, passcode);
        setSolveResult(status);
        if (status.executionStatus !== "RUNNING") {
          if (status.runStatus === "saved") {
            const refreshed = await fetchOverview(overview.eventId, passcode);
            setOverview(refreshed);
          }
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Solve request failed");
      }
    } finally {
      setSolving(false);
    }
  }

  const assignments = overview.plan?.assignments ?? [];
  const unitMap = new Map(overview.units.map((u) => [u.id, u]));
  const selectedTable = overview.tables.find((t) => t.id === selectedTableId) ?? null;
  const selectedUnits = selectedTable
    ? assignments
        .filter(([, tid]) => tid === selectedTable.id)
        .map(([uid]) => unitMap.get(uid))
        .filter((u): u is NonNullable<typeof u> => Boolean(u))
    : [];
  const selectedSeatsUsed = selectedUnits.reduce((sum, u) => sum + u.size, 0);
  const totalGuests = overview.units.reduce((sum, u) => sum + u.size, 0);

  return (
    <div className="min-h-screen bg-[#FAF5EE] text-[#2E131B]">
      <header className="border-b border-[#E2D0BA] bg-[#5C162E] text-[#FAF5EE]">
        <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-serif text-xl font-bold tracking-wide sm:text-2xl">
                Shaadi Seating
              </h1>
              {isUnlocked ? (
                <span className="rounded-full bg-[#D99B26] px-2.5 py-0.5 text-xs font-semibold text-[#2D1606]">
                  Live Planner
                </span>
              ) : (
                <span className="rounded-full border border-[#F2C777]/60 bg-[#FAF5EE]/10 px-2.5 py-0.5 text-xs font-semibold text-[#F6DFB2]">
                  Sample (Read-Only)
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-[#F2DFD3]">
              {overview.tables.length} tables · {overview.units.length} families · {totalGuests}{" "}
              guests
              {overview.plan ? ` · Plan v${overview.plan.version}` : ""}
            </p>
          </div>

          {!isUnlocked ? (
            <form onSubmit={handleUnlock} className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="Planner passcode"
                aria-label="Planner passcode"
                autoComplete="off"
                className="min-h-[44px] w-44 rounded-lg border border-[#F2C777]/40 bg-[#461022] px-3 text-sm text-[#FAF5EE] placeholder-[#D8BFC6] focus:border-[#D99B26] focus:outline-none"
              />
              <button
                type="submit"
                disabled={unlocking}
                className="min-h-[44px] min-w-[44px] rounded-lg bg-[#D99B26] px-4 text-sm font-semibold text-[#2D1606] transition hover:bg-[#E7AF42] disabled:opacity-60"
              >
                {unlocking ? "Checking…" : "Unlock"}
              </button>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSolve}
                disabled={solving}
                className="min-h-[44px] min-w-[44px] rounded-lg bg-[#D99B26] px-5 text-sm font-semibold text-[#2D1606] transition hover:bg-[#E7AF42] disabled:opacity-60"
              >
                {solving ? "Solving…" : "Solve"}
              </button>
              <button
                type="button"
                onClick={handleLock}
                className="min-h-[44px] min-w-[44px] rounded-lg border border-[#F2C777]/50 px-3 text-sm font-medium text-[#FAF5EE] hover:bg-[#461022]"
              >
                Lock
              </button>
            </div>
          )}
        </div>
        {authError && (
          <div className="mx-auto max-w-5xl px-4 pb-3">
            <p role="alert" className="rounded-lg bg-[#3D0B1C] px-3 py-2 text-xs text-[#FFD7D7]">
              {authError}
            </p>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-5">
        {/* Solve Status Banner */}
        {(solveResult || solveError) && (
          <section
            aria-live="polite"
            className="rounded-xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm"
          >
            {solveError && <p className="text-sm font-medium text-[#8B1E24]">{solveError}</p>}
            {solveResult && solveResult.executionStatus === "RUNNING" && (
              <p className="text-sm font-medium text-[#7A4B0C]">
                Solving seating rules… checking status.
              </p>
            )}
            {solveResult && solveResult.runStatus === "saved" && (
              <p className="text-sm font-semibold text-[#255A32]">
                Saved Plan v{solveResult.savedVersion} (
                {String(solveResult.stats?.guests_moved ?? 0)} guests moved, score{" "}
                {String(solveResult.stats?.preference_score ?? 0)}).
              </p>
            )}
            {solveResult && solveResult.runStatus === "infeasible" && (
              <div className="space-y-1.5">
                <p className="text-sm font-semibold text-[#8B1E24]">
                  No valid seating plan exists under the current hard rules:
                </p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-[#4A2C2A]">
                  {(solveResult.conflicts ?? []).map((c, idx) => (
                    <li key={idx}>
                      {formatConflictPlainEnglish(c, overview.rules, overview.units)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {solveResult && solveResult.runStatus === "timeout" && (
              <p className="text-sm font-semibold text-[#7A4B0C]">
                Solver timed out after 15 s. No plan was saved; try relaxing a rule.
              </p>
            )}
            {solveResult && solveResult.runStatus === "stale" && (
              <p className="text-sm font-semibold text-[#7A4B0C]">
                Another plan was saved while this run was solving. Reload and re-solve.
              </p>
            )}
            {solveResult &&
              (solveResult.runStatus === "failed" ||
                solveResult.executionStatus === "FAILED") && (
                <p className="text-sm font-semibold text-[#8B1E24]">
                  Solve run failed. Please try again.
                </p>
              )}
          </section>
        )}

        {/* SVG Floor Plan */}
        <FloorPlanSvg
          tables={overview.tables}
          units={overview.units}
          assignments={assignments}
          selectedTableId={selectedTableId}
          onSelectTable={setSelectedTableId}
        />

        {/* Selected Table Details */}
        {selectedTable && (
          <section className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE2D0] pb-3">
              <div>
                <h2 className="font-serif text-lg font-bold text-[#5C162E]">
                  Table {selectedTable.id}
                </h2>
                <p className="text-xs text-[#6E4942]">
                  {selectedSeatsUsed} / {selectedTable.capacity} seats ·{" "}
                  {selectedTable.side} side · warmth {selectedTable.warmth}/2
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs">
                {selectedTable.wheelchair_spots > 0 && (
                  <span className="rounded-full bg-[#EFE2D0] px-2.5 py-1 font-medium text-[#5C162E]">
                    ♿ {selectedTable.wheelchair_spots} wheelchair spot
                    {selectedTable.wheelchair_spots > 1 ? "s" : ""}
                  </span>
                )}
                {selectedTable.draught && (
                  <span className="rounded-full border border-dashed border-[#8A5A44] px-2.5 py-1 font-medium text-[#6E4942]">
                    〰 Draughty
                  </span>
                )}
              </div>
            </div>

            {selectedUnits.length === 0 ? (
              <p className="pt-3 text-sm text-[#6E4942]">No families assigned to this table.</p>
            ) : (
              <ul className="divide-y divide-[#EFE2D0] pt-1">
                {selectedUnits.map((unit) => (
                  <li key={unit.id} className="flex items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="text-sm font-semibold text-[#2E131B]">{unit.label}</p>
                      <div className="mt-0.5 flex flex-wrap gap-1.5 text-[11px] text-[#6E4942]">
                        <span>{unit.size} guests</span>
                        <span>· {unit.status}</span>
                        {unit.needs.includes("elderly") && (
                          <span className="rounded bg-[#F6DFB2] px-1.5 py-0.5 text-[#3B1E14]">
                            Elderly
                          </span>
                        )}
                        {unit.needs.includes("wheelchair") && (
                          <span className="rounded bg-[#EFE2D0] px-1.5 py-0.5 text-[#5C162E]">
                            ♿ Wheelchair
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
