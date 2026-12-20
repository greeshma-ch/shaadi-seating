import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import sampleData from "../data/sampleEvent.json";
import { FloorPlanSvg } from "../map/FloorPlanSvg";
import { API_BASE_URL, checkInGuest, type CheckInResponse } from "../planner/api";
import type { EventOverview, Table, Unit } from "../planner/types";
import { selectGuestCaption } from "./captions";
import { DEMO_CODES, getSampleTableMates, resolveBundledDemoCode } from "./demoCodes";
import { buildGuestDirections } from "./directions";
import { consumeAndCleanGuestUrl, ensureCleanGuestUrl } from "./guestUrl";
import { findGuestPath } from "./pathfinder";
import { PetalConfettiCanvas } from "./PetalConfettiCanvas";
import { CaptionWithHiddenEmojis, WelcomeDialog } from "./WelcomeDialog";

const Hall3DView = lazy(() => import("../hall3d/Hall3DView"));

const SAMPLE_OVERVIEW = sampleData as unknown as Omit<EventOverview, "units"> & {
  units: Array<Unit & { demoCode?: string }>;
};

export function GuestPage() {
  const [initialUrl] = useState(() =>
    typeof window !== "undefined"
      ? consumeAndCleanGuestUrl(window.location, window.history)
      : { eventId: "event-hall-v2", code: "", isSample: false }
  );
  const [eventId] = useState(initialUrl.eventId);
  const isSampleMode = !API_BASE_URL || initialUrl.isSample;
  const [codeInput, setCodeInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<CheckInResponse | null>(null);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [seatedWithLabels, setSeatedWithLabels] = useState<string[]>([]);
  const [show3D, setShow3D] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [caption, setCaption] = useState("");
  const submitBtnRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const sessionCaptionCacheRef = useRef<Map<string, string>>(new Map());

  const prefersReducedMotion = useMemo(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  const handleCloseWelcome = useCallback(() => {
    setWelcomeOpen(false);
    requestAnimationFrame(() => {
      openerRef.current?.focus();
    });
  }, []);

  function openWelcomeForResult(resp: CheckInResponse, demo: boolean) {
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      openerRef.current = document.activeElement;
    } else {
      openerRef.current = submitBtnRef.current;
    }
    const nextCaption = selectGuestCaption({
      tableLabel: resp.table.label,
      needs: resp.unit.needs,
      isDemo: demo,
      sessionKey: `${resp.eventId}:${resp.table.label}`,
      sessionCache: sessionCaptionCacheRef.current,
    });
    setCaption(nextCaption);
    setResult(resp);
    setWelcomeOpen(true);
  }

  async function submitCode(rawCode: string, targetEventId: string) {
    if (typeof window !== "undefined") {
      ensureCleanGuestUrl(window.location, window.history);
    }
    const cleanCode = rawCode.trim().toUpperCase();
    if (!cleanCode) {
      setErrorMsg("Please enter the 8-character code from your invitation.");
      return;
    }

    setErrorMsg(null);
    setShow3D(false);

    // Bundled sample demo codes work only in bundled sample mode, with zero API calls.
    if (isSampleMode) {
      const demoResp = resolveBundledDemoCode(cleanCode, SAMPLE_OVERVIEW);
      if (demoResp) {
        setCodeInput("");
        setIsDemoMode(true);
        setSeatedWithLabels(getSampleTableMates(cleanCode, SAMPLE_OVERVIEW, 9));
        openWelcomeForResult(demoResp, true);
        return;
      }
    }

    // Never send a bundled demo code to the live check-in API.
    if ((DEMO_CODES as readonly string[]).includes(cleanCode)) {
      setCodeInput("");
      setResult(null);
      setSeatedWithLabels([]);
      setErrorMsg("We couldn't find that code. Please check your invitation card or ask an usher.");
      return;
    }

    setLoading(true);
    setIsDemoMode(false);
    setSeatedWithLabels([]);
    try {
      const resp = await checkInGuest(targetEventId, cleanCode);
      openWelcomeForResult(resp, false);
    } catch {
      setResult(null);
      setErrorMsg("We couldn't find that code. Please check your invitation card or ask an usher.");
    } finally {
      setLoading(false);
      setCodeInput("");
    }
  }

  useEffect(() => {
    if (initialUrl.code) {
      void submitCode(initialUrl.code, initialUrl.eventId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const directionLines = useMemo(() => {
    if (!result) return [];
    return buildGuestDirections({
      table: result.table,
      allTables: result.tables,
      pathPoints,
      isWheelchair,
    });
  }, [result, pathPoints, isWheelchair]);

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
    <>
      <PetalConfettiCanvas active={welcomeOpen} reducedMotion={prefersReducedMotion} />
      {result && (
        <WelcomeDialog
          open={welcomeOpen}
          familyName={result.unit.label}
          familySize={result.unit.size}
          tableLabel={result.table.label}
          caption={caption}
          onClose={handleCloseWelcome}
        />
      )}

      <div
        aria-hidden={welcomeOpen ? true : undefined}
        inert={welcomeOpen ? true : undefined}
        className="min-h-screen bg-[#FAF5EE] text-[#2E131B]"
      >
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
                placeholder="Enter 8-character code (or try DEMO2026)"
                autoComplete="off"
                className="min-h-[44px] rounded-lg border border-[#D4BFA8] bg-white px-3 text-base tracking-wider text-[#2E131B] uppercase focus:border-[#5C162E] focus:outline-none"
              />
            </label>
            <button
              ref={submitBtnRef}
              type="submit"
              disabled={loading}
              className="min-h-[44px] rounded-lg bg-[#5C162E] px-5 text-sm font-semibold text-[#FAF5EE] hover:bg-[#741D3B] disabled:opacity-60"
            >
              {loading ? "Checking…" : "Find my table"}
            </button>
          </form>

          {isSampleMode && (
            <p className="mt-2.5 text-xs text-[#6E4942]">
              Try a demo code: {DEMO_CODES.join(", ")}
            </p>
          )}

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
                    ? `This route stays in the aisles · Wheelchair spots at this table: ${result.table.wheelchair_spots}`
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
                  guestMode={true}
                  onFallbackTo2D={() => setShow3D(false)}
                />
              </Suspense>
            ) : (
              <div className="grid gap-4 md:grid-cols-3 md:items-start">
                <div className="md:col-span-2">
                  <FloorPlanSvg
                    tables={mapTables}
                    units={guestUnitOnly}
                    assignments={guestAssignmentOnly}
                    selectedTableId={result.table.label}
                    onSelectTable={() => {}}
                    pathPoints={pathPoints}
                    guestMode={true}
                  />
                </div>
                <div className="space-y-3">
                  {caption && (
                    <div className="relative rounded-2xl border border-[#D4AF37] bg-[#FFF6E8] p-3.5 text-sm text-[#5C162E] shadow-sm">
                      <p className="font-medium leading-relaxed">
                        <CaptionWithHiddenEmojis caption={caption} />
                      </p>
                    </div>
                  )}
                  <div className="rounded-2xl border border-[#E2D0BA] bg-[#FAF5EE] p-3.5 text-xs text-[#2E131B] space-y-1.5">
                    <p className="font-semibold text-[#5C162E]">Directions to Table {result.table.label}</p>
                    <ul className="list-disc space-y-1 pl-4">
                      {directionLines.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                  {isSampleMode && isDemoMode && seatedWithLabels.length > 0 && (
                    <div className="rounded-2xl border border-[#E2D0BA] bg-[#FAF5EE] p-3.5 text-xs text-[#2E131B] space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-[#5C162E]">
                          Aap in parivaron ke saath baithenge:
                        </p>
                        <span className="rounded-full bg-[#F2C777] px-2 py-0.5 text-[10px] font-semibold text-[#2D1606]">
                          Sample
                        </span>
                      </div>
                      <ul className="list-disc space-y-0.5 pl-4">
                        {seatedWithLabels.map((lbl, idx) => (
                          <li key={idx}>{lbl}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
    </>
  );
}
