import { lazy, Suspense, useState, type FormEvent } from "react";
import sampleData from "../data/sampleEvent.json";
import {
  canFitOnRequestedSideWithoutMoving,
  formatRuleSummary,
  formatSideBadge,
  rulesAffectingTable,
  searchFamilies,
  searchUnitsForRule,
  validateLateFamilySubmission,
  type FamilySearchResult,
  type RuleUnitPick,
} from "../hall3d/hallMath";
import { FloorPlanSvg } from "../map/FloorPlanSvg";

const Hall3DView = lazy(() => import("../hall3d/Hall3DView"));
const QrCardsView = lazy(() => import("./QrCardsView"));
import {
  addDemoFiller,
  addLateUnit,
  createRuleAndSolve,
  deleteRuleAndSolve,
  deleteUnit,
  fetchCodesSheet,
  fetchOverview,
  formatConflictPlainEnglish,
  pollSolveStatus,
  removeDemoFiller,
  resetEventArrivals,
  rotateEventCodes,
  startSolve,
  UnauthorizedError,
  type CodeSheetEntry,
} from "./api";
import {
  DEFAULT_PLANNER_EVENT_ID,
  EVENT_OPTIONS,
  getUnlockEventId,
  shouldShowEventSelector,
} from "./plannerConfig";
import type { EventOverview, SolveStatusResponse, Unit } from "./types";

function nextLateFamilyLabel(units: ReadonlyArray<Pick<Unit, "id" | "label">>): string {
  const existing = new Set(units.map((u) => u.label.trim().toLowerCase()));
  let n = units.filter((u) => u.id.startsWith("U_LATE_")).length + 1;
  while (existing.has(`late family ${n}`)) {
    n += 1;
  }
  return `Late family ${n}`;
}

function RuleFamilyPicker({
  id,
  label,
  selected,
  onSelect,
  units,
  assignments,
  tables,
  disabled,
}: {
  id: string;
  label: string;
  selected: RuleUnitPick | null;
  onSelect: (pick: RuleUnitPick | null) => void;
  units: EventOverview["units"];
  assignments: Array<[string, string]>;
  tables: EventOverview["tables"];
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const trimmed = query.trim().slice(0, 40);
  const matches = searchUnitsForRule(query, units, assignments, tables);

  return (
    <div className="relative flex-1 min-w-[180px]">
      <label htmlFor={id} className="block text-xs font-medium text-[#5C162E]">
        {label}
      </label>
      {selected ? (
        <div className="mt-1 flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-[#D4AF37] bg-[#FAF5EE] px-3 text-xs font-semibold text-[#5C162E]">
          <span>
            {selected.label} ({selected.size}) · Table {selected.tableLabel}
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              onSelect(null);
              setQuery("");
            }}
            className="min-h-[36px] rounded px-2 text-xs text-[#8B1E24] hover:bg-[#EFE2D0] disabled:opacity-50"
          >
            Change
          </button>
        </div>
      ) : (
        <>
          <input
            id={id}
            type="text"
            maxLength={40}
            disabled={disabled}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onFocus={() => {
              if (trimmed) setOpen(true);
            }}
            placeholder="Search family…"
            className="mt-1 min-h-[44px] w-full rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B] focus:border-[#5C162E] focus:outline-none disabled:opacity-60"
          />
          {open && trimmed.length > 0 && (
            <div className="mt-1 max-h-48 overflow-y-auto rounded-xl border border-[#D4BFA8] bg-white shadow-md">
              {matches.length === 0 ? (
                <p className="px-3 py-2.5 text-xs text-[#6E4942]">No family found</p>
              ) : (
                matches.map((m) => (
                  <button
                    key={m.unitId}
                    type="button"
                    onClick={() => {
                      onSelect(m);
                      setQuery("");
                      setOpen(false);
                    }}
                    className="flex min-h-[44px] w-full items-center justify-between gap-2 border-b border-[#EFE2D0] px-3 py-2 text-left text-xs text-[#2E131B] last:border-b-0 hover:bg-[#FAF5EE]"
                  >
                    <span>
                      {m.label} ({m.size})
                    </span>
                    <span className="font-semibold text-[#5C162E]">Table {m.tableLabel}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

const SAMPLE_OVERVIEW = sampleData as unknown as EventOverview;

function formatProgressLabel(stage: string | null | undefined, adding: boolean): string {
  if (adding) return "Adding late family…";
  switch (stage) {
    case "solving":
      return "Solving seating rules…";
    case "verifying":
      return "Verifying hard rules…";
    case "saving":
      return "Saving new plan…";
    default:
      return "Running workflow…";
  }
}

export function PlannerPage() {
  const [passcode, setPasscode] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);

  const [overview, setOverview] = useState<EventOverview>(SAMPLE_OVERVIEW);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(
    SAMPLE_OVERVIEW.tables[0]?.id ?? null
  );
  const [viewMode, setViewMode] = useState<"2d" | "3d">("2d");

  const [solving, setSolving] = useState(false);
  const [addingFamily, setAddingFamily] = useState(false);
  const [solveResult, setSolveResult] = useState<SolveStatusResponse | null>(null);
  const [solveError, setSolveError] = useState<string | null>(null);

  const [lateLabel, setLateLabel] = useState(() => nextLateFamilyLabel(SAMPLE_OVERVIEW.units));
  const [lateSize, setLateSize] = useState(6);
  const [lateSide, setLateSide] = useState<"" | "bride" | "groom" | "either">("");
  const [needElderly, setNeedElderly] = useState(false);
  const [needWheelchair, setNeedWheelchair] = useState(false);
  const [lastLatePlacementCheck, setLastLatePlacementCheck] = useState<{
    unitId: string;
    hadRoomOnRequestedSide: boolean;
  } | null>(null);
  const [awayFromPicks, setAwayFromPicks] = useState<
    Array<{ unitId: string; label: string; tableLabel: string; hard: boolean }>
  >([]);
  const [awayPickerValue, setAwayPickerValue] = useState<RuleUnitPick | null>(null);
  const [lastAddedUnitId, setLastAddedUnitId] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);

  const [ruleUnitA, setRuleUnitA] = useState<RuleUnitPick | null>(null);
  const [ruleUnitB, setRuleUnitB] = useState<RuleUnitPick | null>(null);
  const [ruleType, setRuleType] = useState<"apart" | "together" | "near">("apart");
  const [ruleHard, setRuleHard] = useState(true);
  const [ruleDistance, setRuleDistance] = useState(6);
  const [ruleNote, setRuleNote] = useState("");
  const [qrEntries, setQrEntries] = useState<CodeSheetEntry[] | null>(null);
  const [qrBusy, setQrBusy] = useState(false);

  const [selectedEventId, setSelectedEventId] = useState<string>(DEFAULT_PLANNER_EVENT_ID);

  const [familyQuery, setFamilyQuery] = useState("");
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(-1);
  const [selectedFamilyResult, setSelectedFamilyResult] = useState<FamilySearchResult | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ tableId: string; seq: number } | null>(null);

  const isUnlocked = passcode !== null;
  const hasDemoFiller = overview.units.some((u) => u.id.startsWith("U_FILL_"));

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
      const unlockEventId = getUnlockEventId();
      const liveOverview = await fetchOverview(unlockEventId, candidate);
      setSelectedEventId(unlockEventId);
      setPasscode(candidate);
      setPasscodeInput("");
      setOverview(liveOverview);
      setSolveResult(null);
      setSolveError(null);
      setLastAddedUnitId(null);
    } catch (err) {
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

  async function handleSwitchEvent(nextEventId: string) {
    setSelectedEventId(nextEventId);
    setFamilyQuery("");
    setSuggestionsOpen(false);
    setActiveSuggestionIdx(-1);
    setSelectedFamilyResult(null);
    setFocusRequest(null);
    if (!passcode || solving) return;
    setSolveError(null);
    setSolveResult(null);
    setLastAddedUnitId(null);
    try {
      const liveOverview = await fetchOverview(nextEventId, passcode);
      setOverview(liveOverview);
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : "Could not load event");
    }
  }

  function handleLock() {
    setPasscode(null);
    setPasscodeInput("");
    setAuthError(null);
    setOverview(SAMPLE_OVERVIEW);
    setSolveResult(null);
    setSolveError(null);
    setLastAddedUnitId(null);
    setQrEntries(null);
  }

  async function pollRunId(
    runId: string,
    activePasscode: string,
    cleanupUnitId?: string
  ): Promise<void> {
    while (true) {
      const status = await pollSolveStatus(overview.eventId, runId, activePasscode);
      setSolveResult(status);
      if (status.executionStatus !== "RUNNING") {
        if (status.runStatus === "saved") {
          const refreshed = await fetchOverview(overview.eventId, activePasscode);
          setOverview(refreshed);
          setLateLabel(nextLateFamilyLabel(refreshed.units));
          if (cleanupUnitId) {
            setLastAddedUnitId(cleanupUnitId);
          }
        } else {
          if (cleanupUnitId) {
            await deleteUnit(overview.eventId, activePasscode, cleanupUnitId).catch(() => {});
          }
          const refreshed = await fetchOverview(overview.eventId, activePasscode).catch(() => null);
          if (refreshed) {
            setOverview(refreshed);
            setLateLabel(nextLateFamilyLabel(refreshed.units));
          }
          setLastAddedUnitId(null);
        }
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  async function runSolveAndPoll(
    activePasscode: string,
    cleanupUnitId?: string,
    apartRules?: Array<{ unitIdA: string; unitIdB: string; hard: boolean }>
  ): Promise<void> {
    const { runId } = await startSolve(overview.eventId, activePasscode, apartRules);
    await pollRunId(runId, activePasscode, cleanupUnitId);
  }

  async function handleSolve() {
    if (!passcode || solving) return;
    setSolving(true);
    setSolveError(null);
    setSolveResult(null);
    setLastAddedUnitId(null);
    try {
      await runSolveAndPoll(passcode);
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

  async function handleAddLateFamily(e: FormEvent) {
    e.preventDefault();
    if (!passcode || solving) return;
    const trimmed = lateLabel.trim();
    const validationError = validateLateFamilySubmission(trimmed, lateSide);
    if (validationError) {
      setSolveError(validationError);
      return;
    }
    if (!lateSide) return;
    const needs: Array<"wheelchair" | "elderly"> = [];
    if (needElderly) needs.push("elderly");
    if (needWheelchair) needs.push("wheelchair");

    const mappedSide: "bride" | "groom" | "shared" = lateSide === "either" ? "shared" : lateSide;
    const hardApartIds = awayFromPicks.filter((p) => p.hard).map((p) => p.unitId);
    const hadRoomOnRequestedSide = canFitOnRequestedSideWithoutMoving(
      mappedSide,
      lateSize,
      needs,
      overview.tables,
      overview.units,
      assignments,
      hardApartIds
    );

    setSolving(true);
    setAddingFamily(true);
    setSolveError(null);
    setSolveResult(null);
    setLastAddedUnitId(null);
    setLastLatePlacementCheck(null);

    let createdUnitId: string | undefined;
    try {
      const requestId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
      const { unit } = await addLateUnit(overview.eventId, passcode, {
        label: trimmed,
        size: lateSize,
        side: lateSide,
        needs,
        requestId,
      });
      createdUnitId = unit.id;
      setLastLatePlacementCheck({ unitId: unit.id, hadRoomOnRequestedSide });
      setAddingFamily(false);
      const apartRules = awayFromPicks.map((p) => ({
        unitIdA: unit.id,
        unitIdB: p.unitId,
        hard: p.hard,
      }));
      await runSolveAndPoll(passcode, createdUnitId, apartRules);
      setAwayFromPicks([]);
      setLateSide("");
    } catch (err) {
      setAddingFamily(false);
      if (createdUnitId && passcode) {
        await deleteUnit(overview.eventId, passcode, createdUnitId).catch(() => {});
      }
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Could not add late family");
      }
    } finally {
      setAddingFamily(false);
      setSolving(false);
    }
  }

  async function handleAddRule(e: FormEvent) {
    e.preventDefault();
    if (!passcode || solving || demoBusy) return;
    if (!ruleUnitA || !ruleUnitB) {
      setSolveError("Select both Family A and Family B from the search.");
      return;
    }
    if (ruleUnitA.unitId === ruleUnitB.unitId) {
      setSolveError("Choose two different families.");
      return;
    }
    const trimmedNote = ruleNote.trim().slice(0, 80);
    setSolving(true);
    setSolveError(null);
    setSolveResult(null);
    try {
      const { runId } = await createRuleAndSolve(overview.eventId, passcode, {
        type: ruleType,
        unit_ids: [ruleUnitA.unitId, ruleUnitB.unitId],
        hard: ruleHard,
        ...(ruleType === "near" ? { max_distance_m: ruleDistance } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
      await pollRunId(runId, passcode);
      setRuleUnitA(null);
      setRuleUnitB(null);
      setRuleNote("");
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Could not add rule");
      }
    } finally {
      setSolving(false);
    }
  }

  async function handleRemoveRule(ruleId: string) {
    if (!passcode || solving || demoBusy) return;
    setSolving(true);
    setSolveError(null);
    setSolveResult(null);
    try {
      const { runId } = await deleteRuleAndSolve(overview.eventId, passcode, ruleId);
      await pollRunId(runId, passcode);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Could not remove rule");
      }
    } finally {
      setSolving(false);
    }
  }

  async function handleUndoLateFamily() {
    if (!passcode || !lastAddedUnitId || solving) return;
    const toRemove = lastAddedUnitId;
    setSolving(true);
    setSolveError(null);
    setSolveResult(null);
    try {
      await deleteUnit(overview.eventId, passcode, toRemove);
      setLastAddedUnitId(null);
      await runSolveAndPoll(passcode);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Undo failed");
      }
    } finally {
      setSolving(false);
    }
  }

  async function handleRemoveAllLateFamilies() {
    if (!passcode || solving || demoBusy) return;
    const lateIds = overview.units.filter((u) => u.id.startsWith("U_LATE_")).map((u) => u.id);
    if (lateIds.length === 0) return;
    setSolving(true);
    setSolveError(null);
    setSolveResult(null);
    try {
      for (const uid of lateIds) {
        await deleteUnit(overview.eventId, passcode, uid);
      }
      setLastAddedUnitId(null);
      await runSolveAndPoll(passcode);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Could not remove late families");
      }
    } finally {
      setSolving(false);
    }
  }

  async function handleOpenQrCards() {
    if (!passcode || qrBusy) return;
    setQrBusy(true);
    setSolveError(null);
    try {
      const sheet = await fetchCodesSheet(overview.eventId, passcode);
      setQrEntries(sheet.codes);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Could not load code sheet");
      }
    } finally {
      setQrBusy(false);
    }
  }

  async function handleRotateCodes() {
    if (!passcode || qrBusy || solving) return;
    setQrBusy(true);
    setSolveError(null);
    try {
      await rotateEventCodes(overview.eventId, passcode);
      if (qrEntries) {
        const sheet = await fetchCodesSheet(overview.eventId, passcode);
        setQrEntries(sheet.codes);
      }
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Could not rotate codes");
      }
    } finally {
      setQrBusy(false);
    }
  }

  async function handleResetArrivals() {
    if (!passcode || demoBusy || solving) return;
    setDemoBusy(true);
    setSolveError(null);
    try {
      await resetEventArrivals(overview.eventId, passcode);
      const refreshed = await fetchOverview(overview.eventId, passcode);
      setOverview(refreshed);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Could not reset arrivals");
      }
    } finally {
      setDemoBusy(false);
    }
  }

  async function handleToggleDemoFiller() {
    if (!passcode || demoBusy || solving) return;
    setDemoBusy(true);
    setSolveError(null);
    try {
      if (hasDemoFiller) {
        await removeDemoFiller(overview.eventId, passcode);
      } else {
        await addDemoFiller(overview.eventId, passcode);
      }
      const refreshed = await fetchOverview(overview.eventId, passcode);
      setOverview(refreshed);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleLock();
        setAuthError("Incorrect passcode");
      } else {
        setSolveError(err instanceof Error ? err.message : "Demo filler update failed");
      }
    } finally {
      setDemoBusy(false);
    }
  }

  const assignments = overview.plan?.assignments ?? [];
  const unitMap = new Map(overview.units.map((u) => [u.id, u]));
  const tableLabelMap = new Map(overview.tables.map((t) => [t.id, t.label ?? t.id]));
  const tblLabel = (tid: string) => tableLabelMap.get(tid) ?? tid;
  const selectedTable = overview.tables.find((t) => t.id === selectedTableId) ?? null;
  const selectedUnits = selectedTable
    ? assignments
        .filter(([, tid]) => tid === selectedTable.id)
        .map(([uid]) => unitMap.get(uid))
        .filter((u): u is NonNullable<typeof u> => Boolean(u))
    : [];
  const selectedSeatsUsed = selectedUnits.reduce((sum, u) => sum + u.size, 0);
  const totalGuests = overview.units.reduce((sum, u) => sum + u.size, 0);

  const movedDetails = solveResult?.runStatus === "saved" ? solveResult.movedDetails ?? [] : [];
  const addedUnits = solveResult?.runStatus === "saved" ? solveResult.addedUnits ?? [] : [];
  const addedUnitIds = new Set(addedUnits.map((a) => a.unitId));
  const assignmentByUnit = new Map(assignments);
  const existingLateUnits =
    solveResult?.runStatus === "saved"
      ? overview.units
          .filter((u) => u.id.startsWith("U_LATE_") && !addedUnitIds.has(u.id))
          .map((u) => ({
            unitId: u.id,
            label: u.label,
            size: u.size,
            toTable: assignmentByUnit.get(u.id) ?? "",
          }))
          .filter((u) => u.toTable !== "")
      : [];
  const movedFromTableIds = new Set(movedDetails.map((m) => m.fromTable));
  const movedToTableIds = new Set(movedDetails.map((m) => m.toTable));

  const trimmedFamilyQuery = familyQuery.trim().slice(0, 40);
  const familySuggestions = searchFamilies(
    familyQuery,
    overview.units,
    assignments,
    overview.tables
  );

  function selectFamilyResult(item: FamilySearchResult) {
    setSelectedFamilyResult(item);
    setFamilyQuery(item.label);
    setSuggestionsOpen(false);
    setActiveSuggestionIdx(-1);
    setSelectedTableId(item.tableId);
    setFocusRequest((prev) => ({ tableId: item.tableId, seq: (prev?.seq ?? 0) + 1 }));
  }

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
              {shouldShowEventSelector(EVENT_OPTIONS) && (
                <select
                  aria-label="Select event"
                  value={selectedEventId}
                  onChange={(e) => handleSwitchEvent(e.target.value)}
                  disabled={solving}
                  className="min-h-[44px] rounded-lg border border-[#F2C777]/50 bg-[#461022] px-2.5 text-xs font-semibold text-[#FAF5EE]"
                >
                  {EVENT_OPTIONS.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              )}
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
                onClick={handleOpenQrCards}
                disabled={qrBusy || solving}
                className="min-h-[44px] rounded-lg border border-[#F2C777]/50 px-3 text-xs font-semibold text-[#FAF5EE] hover:bg-[#461022] disabled:opacity-60"
              >
                {qrBusy ? "Loading…" : "Print QR cards"}
              </button>
              <button
                type="button"
                onClick={handleRotateCodes}
                disabled={qrBusy || solving}
                className="min-h-[44px] rounded-lg border border-[#F2C777]/50 px-3 text-xs font-semibold text-[#FAF5EE] hover:bg-[#461022] disabled:opacity-60"
              >
                Rotate codes
              </button>
              <button
                type="button"
                onClick={handleResetArrivals}
                disabled={demoBusy || solving}
                className="min-h-[44px] rounded-lg border border-[#F2C777]/50 px-3 text-xs font-semibold text-[#FAF5EE] hover:bg-[#461022] disabled:opacity-60"
              >
                Reset arrivals
              </button>
              <button
                type="button"
                onClick={handleLock}
                disabled={solving}
                className="min-h-[44px] min-w-[44px] rounded-lg border border-[#F2C777]/50 px-3 text-sm font-medium text-[#FAF5EE] hover:bg-[#461022] disabled:opacity-60"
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
        {isUnlocked && qrEntries && (
          <Suspense
            fallback={
              <div className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-6 text-center text-sm text-[#5C162E]">
                Loading QR cards…
              </div>
            }
          >
            <QrCardsView
              eventId={overview.eventId}
              entries={qrEntries}
              onClose={() => setQrEntries(null)}
            />
          </Suspense>
        )}

        {/* Add Late Family & Demo Helper (Planner Only) */}
        {isUnlocked && (
          <section className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE2D0] pb-3">
              <h2 className="font-serif text-base font-bold text-[#5C162E]">Add late family</h2>
              <div className="flex flex-wrap gap-2">
                {overview.units.some((u) => u.id.startsWith("U_LATE_")) && (
                  <button
                    type="button"
                    onClick={handleRemoveAllLateFamilies}
                    disabled={demoBusy || solving}
                    className="min-h-[44px] rounded-lg border border-[#8B1E24]/40 bg-[#FDF2F2] px-3 text-xs font-semibold text-[#8B1E24] hover:bg-[#FADBD8] disabled:opacity-60"
                  >
                    Remove all late families
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleToggleDemoFiller}
                  disabled={demoBusy || solving}
                  className="min-h-[44px] rounded-lg border border-[#8A5A44]/40 bg-[#FAF5EE] px-3 text-xs font-semibold text-[#5C162E] hover:bg-[#EFE2D0] disabled:opacity-60"
                >
                  {demoBusy
                    ? "Updating…"
                    : hasDemoFiller
                    ? "Remove demo filler"
                    : "Demo: no free table"}
                </button>
              </div>
            </div>

            <form onSubmit={handleAddLateFamily} className="mt-3 flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs font-medium text-[#5C162E]">
                Family label
                <input
                  type="text"
                  maxLength={40}
                  value={lateLabel}
                  onChange={(e) => setLateLabel(e.target.value)}
                  className="min-h-[44px] w-48 rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B] focus:border-[#5C162E] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium text-[#5C162E]">
                Seats
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={lateSize}
                  onChange={(e) => setLateSize(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                  className="min-h-[44px] w-20 rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B] focus:border-[#5C162E] focus:outline-none"
                />
              </label>

              <fieldset className="flex flex-col gap-1">
                <legend className="text-xs font-medium text-[#5C162E]">Side (required)</legend>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { value: "bride", text: "Bride" },
                      { value: "groom", text: "Groom" },
                      { value: "either", text: "Either" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setLateSide(opt.value)}
                      aria-pressed={lateSide === opt.value}
                      className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold ${
                        lateSide === opt.value
                          ? "bg-[#5C162E] text-[#FAF5EE]"
                          : "border border-[#D4BFA8] bg-white text-[#5C162E]"
                      }`}
                    >
                      {opt.text}
                    </button>
                  ))}
                </div>
              </fieldset>

              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[#E2D0BA] bg-[#FAF5EE] px-3 text-xs font-medium text-[#5C162E]">
                <input
                  type="checkbox"
                  checked={needElderly}
                  onChange={(e) => setNeedElderly(e.target.checked)}
                  className="h-4 w-4 accent-[#5C162E]"
                />
                Elderly
              </label>

              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[#E2D0BA] bg-[#FAF5EE] px-3 text-xs font-medium text-[#5C162E]">
                <input
                  type="checkbox"
                  checked={needWheelchair}
                  onChange={(e) => setNeedWheelchair(e.target.checked)}
                  className="h-4 w-4 accent-[#5C162E]"
                />
                ♿ Wheelchair
              </label>

              <button
                type="submit"
                disabled={solving || demoBusy}
                className="min-h-[44px] rounded-lg bg-[#5C162E] px-4 text-sm font-semibold text-[#FAF5EE] transition hover:bg-[#741D3B] disabled:opacity-60"
              >
                {solving ? "Working…" : "Add & Solve"}
              </button>
            </form>

            <div className="mt-3 border-t border-[#EFE2D0] pt-3">
              <div className="flex flex-wrap items-end gap-2">
                <RuleFamilyPicker
                  id="late-away-from"
                  label="Keep away from (optional)"
                  selected={awayPickerValue}
                  onSelect={(pick) => {
                    if (pick && !awayFromPicks.some((p) => p.unitId === pick.unitId)) {
                      setAwayFromPicks((prev) => [
                        ...prev,
                        { unitId: pick.unitId, label: pick.label, tableLabel: pick.tableLabel, hard: true },
                      ]);
                    }
                    setAwayPickerValue(null);
                  }}
                  units={overview.units}
                  assignments={assignments}
                  tables={overview.tables}
                  disabled={solving || demoBusy}
                />
              </div>
              {awayFromPicks.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {awayFromPicks.map((p) => (
                    <span
                      key={p.unitId}
                      className="inline-flex min-h-[36px] items-center gap-2 rounded-full border border-[#D4BFA8] bg-[#FAF5EE] px-3 py-1 text-xs text-[#5C162E]"
                    >
                      <span>
                        {p.label} (Table {p.tableLabel})
                      </span>
                      <button
                        type="button"
                        disabled={solving || demoBusy}
                        onClick={() =>
                          setAwayFromPicks((prev) =>
                            prev.map((item) =>
                              item.unitId === p.unitId ? { ...item, hard: !item.hard } : item
                            )
                          )
                        }
                        className="rounded bg-[#EFE2D0] px-1.5 py-0.5 font-semibold"
                      >
                        {p.hard ? "Hard" : "Soft"}
                      </button>
                      <button
                        type="button"
                        disabled={solving || demoBusy}
                        aria-label={`Remove ${p.label}`}
                        onClick={() =>
                          setAwayFromPicks((prev) => prev.filter((item) => item.unitId !== p.unitId))
                        }
                        className="font-bold text-[#8B1E24]"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Seating Rules Panel (Planner Only) */}
        {isUnlocked && (
          <section className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm space-y-3">
            <div className="border-b border-[#EFE2D0] pb-2">
              <h2 className="font-serif text-base font-bold text-[#5C162E]">Seating rules</h2>
              <p className="mt-0.5 text-xs text-[#6E4942]">
                Rules apply to families. To separate two people in the same family, split the family first.
              </p>
            </div>

            <form onSubmit={handleAddRule} className="space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <RuleFamilyPicker
                  id="rule-family-a"
                  label="Family A"
                  selected={ruleUnitA}
                  onSelect={setRuleUnitA}
                  units={overview.units}
                  assignments={assignments}
                  tables={overview.tables}
                  disabled={solving || demoBusy}
                />
                <RuleFamilyPicker
                  id="rule-family-b"
                  label="Family B"
                  selected={ruleUnitB}
                  onSelect={setRuleUnitB}
                  units={overview.units}
                  assignments={assignments}
                  tables={overview.tables}
                  disabled={solving || demoBusy}
                />
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-xs font-medium text-[#5C162E]">
                  Rule
                  <select
                    value={ruleType}
                    disabled={solving || demoBusy}
                    onChange={(e) =>
                      setRuleType(e.target.value as "apart" | "together" | "near")
                    }
                    className="min-h-[44px] rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B]"
                  >
                    <option value="apart">Keep apart</option>
                    <option value="together">Seat together</option>
                    <option value="near">Seat near</option>
                  </select>
                </label>

                {ruleType === "near" && (
                  <label className="flex flex-col gap-1 text-xs font-medium text-[#5C162E]">
                    Max distance (m)
                    <input
                      type="number"
                      min={1}
                      max={50}
                      step={0.5}
                      disabled={solving || demoBusy}
                      value={ruleDistance}
                      onChange={(e) => setRuleDistance(Math.max(1, Number(e.target.value) || 4))}
                      className="min-h-[44px] w-28 rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B]"
                    />
                  </label>
                )}

                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[#E2D0BA] bg-[#FAF5EE] px-3 text-xs font-medium text-[#5C162E]">
                  <input
                    type="checkbox"
                    checked={ruleHard}
                    disabled={solving || demoBusy}
                    onChange={(e) => setRuleHard(e.target.checked)}
                    className="h-4 w-4 accent-[#5C162E]"
                  />
                  {ruleHard ? "Hard rule (must hold)" : "Soft preference"}
                </label>

                <label className="flex flex-1 min-w-[180px] flex-col gap-1 text-xs font-medium text-[#5C162E]">
                  Note (optional, max 80 chars)
                  <input
                    type="text"
                    maxLength={80}
                    disabled={solving || demoBusy}
                    value={ruleNote}
                    onChange={(e) => setRuleNote(e.target.value)}
                    placeholder="Reason for this rule…"
                    className="min-h-[44px] rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B]"
                  />
                </label>

                <button
                  type="submit"
                  disabled={solving || demoBusy || !ruleUnitA || !ruleUnitB}
                  className="min-h-[44px] rounded-lg bg-[#5C162E] px-4 text-sm font-semibold text-[#FAF5EE] transition hover:bg-[#741D3B] disabled:opacity-60"
                >
                  {solving ? "Working…" : "Add rule & Solve"}
                </button>
              </div>
            </form>

            <div className="border-t border-[#EFE2D0] pt-3">
              <p className="text-xs font-semibold text-[#5C162E]">
                Active rules ({overview.rules.length})
              </p>
              {overview.rules.length === 0 ? (
                <p className="mt-1 text-xs text-[#6E4942]">No rules configured.</p>
              ) : (
                <ul className="mt-2 max-h-60 divide-y divide-[#EFE2D0] overflow-y-auto text-xs">
                  {overview.rules.map((r) => (
                    <li
                      key={r.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      <div className="space-y-0.5">
                        <p className="text-[#2E131B]">
                          {formatRuleSummary(r, overview.units, assignments, overview.tables)}
                        </p>
                        {r.note && <p className="text-[11px] text-[#6E4942]">Note: {r.note}</p>}
                      </div>
                      {(r.type === "apart" || r.type === "together" || r.type === "near") && (
                        <button
                          type="button"
                          disabled={solving || demoBusy}
                          onClick={() => handleRemoveRule(r.id)}
                          className="min-h-[44px] rounded-lg border border-[#8B1E24]/40 px-3 text-xs font-semibold text-[#8B1E24] hover:bg-[#FDF2F2] disabled:opacity-50"
                        >
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {/* Solve Status & Moved Families Banner */}
        {(solving || solveResult || solveError) && (
          <section
            aria-live="polite"
            className="rounded-xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm space-y-2"
          >
            {solveError && <p className="text-sm font-medium text-[#8B1E24]">{solveError}</p>}
            {solving && (
              <p className="text-sm font-medium text-[#7A4B0C]">
                {formatProgressLabel(solveResult?.stage, addingFamily)}
              </p>
            )}
            {!solving && solveResult && solveResult.runStatus === "saved" && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-[#255A32]">
                    Saved Plan v{solveResult.savedVersion} (
                    {String(solveResult.guestsMoved ?? solveResult.stats?.guests_moved ?? 0)}{" "}
                    guests moved, score {String(solveResult.stats?.preference_score ?? 0)}).
                  </p>
                  {lastAddedUnitId && (
                    <button
                      type="button"
                      onClick={handleUndoLateFamily}
                      disabled={solving}
                      className="min-h-[44px] rounded-lg border border-[#8B1E24] px-3 text-xs font-semibold text-[#8B1E24] hover:bg-[#FDF2F2] disabled:opacity-60"
                    >
                      Undo late family
                    </button>
                  )}
                </div>

                {addedUnits.length > 0 && (
                  <p className="text-xs text-[#5C162E]">
                    Added:{" "}
                    {addedUnits.map((a, idx) => {
                      const tObj = overview.tables.find((t) => t.id === a.toTable);
                      const uObj = overview.units.find((u) => u.id === a.unitId);
                      const tSide = tObj?.side ?? "shared";
                      const uSide = uObj?.side ?? "shared";
                      const tLbl = tblLabel(a.toTable);
                      let sideNote = "";
                      if (uSide === "shared") {
                        sideNote = `placed at Table ${tLbl}`;
                      } else if (tSide === uSide || tSide === "shared") {
                        sideNote = `Table ${tLbl}, ${uSide} side`;
                      } else if (
                        lastLatePlacementCheck?.unitId === a.unitId &&
                        !lastLatePlacementCheck.hadRoomOnRequestedSide
                      ) {
                        sideNote = `placed at Table ${tLbl} (${tSide} side): no free seats on the ${uSide} side without moving guests`;
                      } else {
                        sideNote = `placed at Table ${tLbl} (${tSide} side)`;
                      }
                      return (
                        <span key={a.unitId}>
                          {idx > 0 ? ", " : ""}
                          {a.label} ({a.size} guests) → {sideNote}
                          {tLbl !== a.toTable && (
                            <span className="ml-1 text-[11px] text-[#8A5A44]">({a.toTable})</span>
                          )}
                        </span>
                      );
                    })}
                  </p>
                )}

                {existingLateUnits.length > 0 && (
                  <p className="text-xs text-[#5C162E]">
                    Late family:{" "}
                    {existingLateUnits.map((u, idx) => (
                      <span key={u.unitId}>
                        {idx > 0 ? ", " : ""}
                        {u.label} ({u.size} guests) → Table {tblLabel(u.toTable)}
                        {tblLabel(u.toTable) !== u.toTable && (
                          <span className="ml-1 text-[11px] text-[#8A5A44]">({u.toTable})</span>
                        )}
                      </span>
                    ))}
                  </p>
                )}

                {movedDetails.length > 0 ? (
                  <div className="rounded-lg border border-[#EFE2D0] bg-[#FAF5EE] p-3">
                    <p className="text-xs font-semibold text-[#5C162E]">
                      Moved families ({solveResult.guestsMoved ?? 0} guests):
                    </p>
                    <ul className="mt-1.5 space-y-1 text-xs text-[#2E131B]">
                      {movedDetails.map((m) => (
                        <li key={m.unitId}>
                          {m.label} ({m.size} guests): Table {tblLabel(m.fromTable)} → Table{" "}
                          {tblLabel(m.toTable)}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-xs text-[#6E4942]">No existing families had to move.</p>
                )}
              </div>
            )}
            {!solving && solveResult && solveResult.runStatus === "infeasible" && (
              <div className="space-y-1.5">
                <p className="text-sm font-semibold text-[#8B1E24]">
                  No valid seating plan exists under the current hard rules (late family removed):
                </p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-[#4A2C2A]">
                  {(solveResult.conflicts ?? []).map((c, idx) => (
                    <li key={idx}>
                      {formatConflictPlainEnglish(c, overview.rules, overview.units, assignments, overview.tables)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!solving && solveResult && solveResult.runStatus === "timeout" && (
              <p className="text-sm font-semibold text-[#7A4B0C]">
                Solver timed out after 15 s. No plan was saved.
              </p>
            )}
            {!solving && solveResult && solveResult.runStatus === "stale" && (
              <p className="text-sm font-semibold text-[#7A4B0C]">
                Another plan was saved while this run was solving. Reload and re-solve.
              </p>
            )}
            {!solving &&
              solveResult &&
              (solveResult.runStatus === "failed" ||
                solveResult.executionStatus === "FAILED") && (
                <p className="text-sm font-semibold text-[#8B1E24]">
                  Solve run failed. Please try again.
                </p>
              )}
          </section>
        )}

        {/* Find a family */}
        <section className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="relative flex-1">
              <label
                htmlFor="find-family-input"
                className="block text-xs font-semibold text-[#5C162E]"
              >
                Find a family
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="find-family-input"
                  type="text"
                  maxLength={40}
                  value={familyQuery}
                  onChange={(e) => {
                    setFamilyQuery(e.target.value);
                    setSuggestionsOpen(true);
                    setActiveSuggestionIdx(-1);
                  }}
                  onFocus={() => {
                    if (trimmedFamilyQuery.length > 0) setSuggestionsOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setSuggestionsOpen(true);
                      if (familySuggestions.length > 0) {
                        setActiveSuggestionIdx((prev) => (prev + 1) % familySuggestions.length);
                      }
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setSuggestionsOpen(true);
                      if (familySuggestions.length > 0) {
                        setActiveSuggestionIdx((prev) =>
                          prev <= 0 ? familySuggestions.length - 1 : prev - 1
                        );
                      }
                    } else if (e.key === "Enter") {
                      if (suggestionsOpen && familySuggestions.length > 0) {
                        e.preventDefault();
                        const idx = activeSuggestionIdx >= 0 ? activeSuggestionIdx : 0;
                        const match = familySuggestions[idx];
                        if (match) selectFamilyResult(match);
                      }
                    } else if (e.key === "Escape") {
                      setSuggestionsOpen(false);
                      setActiveSuggestionIdx(-1);
                    }
                  }}
                  placeholder="Type a family name…"
                  role="combobox"
                  aria-expanded={suggestionsOpen && trimmedFamilyQuery.length > 0}
                  aria-controls="find-family-listbox"
                  aria-activedescendant={
                    activeSuggestionIdx >= 0 ? `family-opt-${activeSuggestionIdx}` : undefined
                  }
                  aria-autocomplete="list"
                  className="min-h-[44px] w-full rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B] focus:border-[#5C162E] focus:outline-none"
                />
                {(familyQuery || selectedFamilyResult) && (
                  <button
                    type="button"
                    onClick={() => {
                      setFamilyQuery("");
                      setSuggestionsOpen(false);
                      setActiveSuggestionIdx(-1);
                      setSelectedFamilyResult(null);
                    }}
                    className="min-h-[44px] min-w-[44px] rounded-lg border border-[#D4BFA8] bg-[#FAF5EE] px-3 text-xs font-semibold text-[#5C162E]"
                  >
                    Clear
                  </button>
                )}
              </div>

              {suggestionsOpen && trimmedFamilyQuery.length > 0 && (
                <div
                  id="find-family-listbox"
                  role="listbox"
                  aria-label="Matching families"
                  className="mt-1.5 max-h-64 overflow-y-auto rounded-xl border border-[#D4BFA8] bg-white shadow-md"
                >
                  {familySuggestions.length === 0 ? (
                    <p className="px-3 py-3 text-sm text-[#6E4942]">No family found</p>
                  ) : (
                    familySuggestions.map((item, idx) => (
                      <button
                        key={`${item.label}-${item.size}-${item.tableId}-${idx}`}
                        id={`family-opt-${idx}`}
                        type="button"
                        role="option"
                        aria-selected={idx === activeSuggestionIdx}
                        onClick={() => selectFamilyResult(item)}
                        className={`flex min-h-[44px] w-full items-center justify-between gap-2 border-b border-[#EFE2D0] px-3 py-2 text-left text-sm last:border-b-0 ${
                          idx === activeSuggestionIdx
                            ? "bg-[#EFE2D0] text-[#2E131B]"
                            : "bg-white text-[#2E131B] hover:bg-[#FAF5EE]"
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span>
                            {item.label} ({item.size})
                          </span>
                          <span className="rounded bg-[#FAF5EE] border border-[#E2D0BA] px-1.5 py-0.5 text-[10px] font-medium text-[#5C162E]">
                            {formatSideBadge(item.side)}
                          </span>
                        </span>
                        <span className="font-semibold text-[#5C162E]">
                          Table {item.tableLabel}
                          {item.tableLabel !== item.tableId && (
                            <span className="ml-1 text-xs font-normal text-[#8A5A44]">
                              ({item.tableId})
                            </span>
                          )}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          <div aria-live="polite" className="sr-only">
            {trimmedFamilyQuery.length > 0
              ? familySuggestions.length === 0
                ? "No family found"
                : `${familySuggestions.length} ${familySuggestions.length === 1 ? "family" : "families"} found`
              : ""}
          </div>

          {selectedFamilyResult && (
            <p
              aria-live="polite"
              className="mt-2.5 rounded-lg border border-[#D4AF37] bg-[#FAF5EE] px-3 py-2 text-sm font-medium text-[#5C162E]"
            >
              {selectedFamilyResult.label} ({selectedFamilyResult.size}) → Table{" "}
              {selectedFamilyResult.tableLabel}
              {selectedFamilyResult.tableLabel !== selectedFamilyResult.tableId && (
                <span className="ml-1.5 text-xs font-normal text-[#8A5A44]">
                  ({selectedFamilyResult.tableId})
                </span>
              )}
            </p>
          )}
        </section>

        {/* View Mode Toggle (2D Map / 3D Hall) */}
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-[#E2D0BA] bg-[#FFFBF5] p-1">
            <button
              type="button"
              onClick={() => setViewMode("2d")}
              className={`min-h-[44px] rounded-lg px-4 text-xs font-semibold ${
                viewMode === "2d" ? "bg-[#5C162E] text-[#FAF5EE]" : "text-[#5C162E]"
              }`}
            >
              2D Map
            </button>
            <button
              type="button"
              onClick={() => setViewMode("3d")}
              className={`min-h-[44px] rounded-lg px-4 text-xs font-semibold ${
                viewMode === "3d" ? "bg-[#5C162E] text-[#FAF5EE]" : "text-[#5C162E]"
              }`}
            >
              3D Hall &amp; Seat View
            </button>
          </div>
        </div>

        {/* 2D SVG Floor Plan or Lazy-Loaded 3D Hall */}
        {viewMode === "3d" ? (
          <Suspense
            fallback={
              <div className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-8 text-center text-sm text-[#5C162E]">
                Loading 3D hall view…
              </div>
            }
          >
            <Hall3DView
              tables={overview.tables}
              units={overview.units}
              rules={overview.rules}
              assignments={assignments}
              selectedTableId={selectedTableId}
              onSelectTable={setSelectedTableId}
              movedDetails={movedDetails}
              addedUnits={addedUnits}
              focusRequest={focusRequest}
              onFallbackTo2D={() => setViewMode("2d")}
            />
          </Suspense>
        ) : (
          <FloorPlanSvg
            tables={overview.tables}
            units={overview.units}
            assignments={assignments}
            selectedTableId={selectedTableId}
            onSelectTable={setSelectedTableId}
            movedFromTableIds={movedFromTableIds}
            movedToTableIds={movedToTableIds}
          />
        )}

        {/* Selected Table Details (2D mode; 3D mode has its own side panel) */}
        {viewMode === "2d" && selectedTable && (
          <section className="rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE2D0] pb-3">
              <div>
                <h2 className="font-serif text-lg font-bold text-[#5C162E]">
                  Table {selectedTable.label ?? selectedTable.id}
                  {selectedTable.label && selectedTable.label !== selectedTable.id && (
                    <span className="ml-1.5 text-xs font-normal text-[#8A5A44]">
                      ({selectedTable.id})
                    </span>
                  )}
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
                        <span className="rounded border border-[#E2D0BA] bg-[#FAF5EE] px-1.5 py-0.5 font-medium text-[#5C162E]">
                          {formatSideBadge(unit.side)}
                        </span>
                        <span>· {unit.status}</span>
                        {unit.id.startsWith("U_FILL_") && (
                          <span className="rounded bg-[#EFE2D0] px-1.5 py-0.5 font-medium text-[#5C162E]">
                            Demo filler
                          </span>
                        )}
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

            {(() => {
              const tableRules = rulesAffectingTable(
                selectedTable.id,
                overview.rules,
                assignments,
                overview.units,
                overview.tables
              );
              return (
                <div className="mt-3 border-t border-[#EFE2D0] pt-3">
                  <p className="text-xs font-semibold text-[#5C162E]">Rules at this table</p>
                  {tableRules.length === 0 ? (
                    <p className="mt-1 text-xs text-[#6E4942]">No special rules for these families.</p>
                  ) : (
                    <ul className="mt-1 space-y-1 text-xs text-[#2E131B]">
                      {tableRules.map((desc, idx) => (
                        <li key={idx}>{desc}</li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })()}
          </section>
        )}
      </main>
    </div>
  );
}
