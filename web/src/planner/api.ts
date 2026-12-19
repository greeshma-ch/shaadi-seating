import type { EventOverview, Rule, SolveStatusResponse, Unit } from "./types";

const RAW_API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "";
export const API_BASE_URL = RAW_API_URL.replace(/\/+$/, "");

export class UnauthorizedError extends Error {
  constructor() {
    super("Incorrect passcode");
  }
}

function requireApiUrl(): string {
  if (!API_BASE_URL) {
    throw new Error("API URL is not configured (VITE_API_URL)");
  }
  return API_BASE_URL;
}

export async function fetchOverview(eventId: string, passcode: string): Promise<EventOverview> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/overview`;
  const resp = await fetch(url, {
    method: "GET",
    headers: { "X-Planner-Passcode": passcode },
  });
  if (resp.status === 401) {
    throw new UnauthorizedError();
  }
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Failed to load event (${resp.status})`);
  }
  return (await resp.json()) as EventOverview;
}

export async function startSolve(
  eventId: string,
  passcode: string,
  apartRules?: Array<{ unitIdA: string; unitIdB: string; hard: boolean }>
): Promise<{ runId: string }> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/solve`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Planner-Passcode": passcode,
    },
    body: JSON.stringify({
      seed: 42,
      ...(apartRules && apartRules.length > 0 ? { apartRules } : {}),
    }),
  });
  if (resp.status === 401) {
    throw new UnauthorizedError();
  }
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not start solve (${resp.status})`);
  }
  return (await resp.json()) as { runId: string };
}

export async function createRuleAndSolve(
  eventId: string,
  passcode: string,
  payload: {
    type: "apart" | "together" | "near";
    unit_ids: [string, string];
    hard: boolean;
    max_distance_m?: number;
    note?: string;
  }
): Promise<{ runId: string; rule: Rule }> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/rules`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Planner-Passcode": passcode,
    },
    body: JSON.stringify({ ...payload, seed: 42 }),
  });
  if (resp.status === 401) throw new UnauthorizedError();
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not add rule (${resp.status})`);
  }
  return (await resp.json()) as { runId: string; rule: Rule };
}

export async function deleteRuleAndSolve(
  eventId: string,
  passcode: string,
  ruleId: string
): Promise<{ runId: string }> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/rules/${encodeURIComponent(ruleId)}`;
  const resp = await fetch(url, {
    method: "DELETE",
    headers: { "X-Planner-Passcode": passcode },
  });
  if (resp.status === 401) throw new UnauthorizedError();
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not remove rule (${resp.status})`);
  }
  return (await resp.json()) as { runId: string };
}

export async function pollSolveStatus(
  eventId: string,
  runId: string,
  passcode: string
): Promise<SolveStatusResponse> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/solve/${encodeURIComponent(runId)}`;
  const resp = await fetch(url, {
    method: "GET",
    headers: { "X-Planner-Passcode": passcode },
  });
  if (resp.status === 401) {
    throw new UnauthorizedError();
  }
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not check solve status (${resp.status})`);
  }
  return (await resp.json()) as SolveStatusResponse;
}

export async function addLateUnit(
  eventId: string,
  passcode: string,
  payload: { label: string; size: number; needs: Array<"wheelchair" | "elderly">; requestId: string }
): Promise<{ unit: Unit }> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/units`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Planner-Passcode": passcode },
    body: JSON.stringify(payload),
  });
  if (resp.status === 401) throw new UnauthorizedError();
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not add late family (${resp.status})`);
  }
  return (await resp.json()) as { unit: Unit };
}

export async function deleteUnit(eventId: string, passcode: string, unitId: string): Promise<void> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/units/${encodeURIComponent(unitId)}`;
  const resp = await fetch(url, {
    method: "DELETE",
    headers: { "X-Planner-Passcode": passcode },
  });
  if (resp.status === 401) throw new UnauthorizedError();
  if (!resp.ok && resp.status !== 404) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not remove unit (${resp.status})`);
  }
}

export async function addDemoFiller(eventId: string, passcode: string): Promise<{ added: Unit[] }> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/demo-fill`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "X-Planner-Passcode": passcode },
  });
  if (resp.status === 401) throw new UnauthorizedError();
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not add demo filler (${resp.status})`);
  }
  return (await resp.json()) as { added: Unit[] };
}

export async function removeDemoFiller(eventId: string, passcode: string): Promise<void> {
  const url = `${requireApiUrl()}/events/${encodeURIComponent(eventId)}/demo-fill`;
  const resp = await fetch(url, {
    method: "DELETE",
    headers: { "X-Planner-Passcode": passcode },
  });
  if (resp.status === 401) throw new UnauthorizedError();
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Could not remove demo filler (${resp.status})`);
  }
}

export function formatConflictPlainEnglish(
  conflict: string,
  rules: Rule[],
  units: Unit[]
): string {
  if (conflict.startsWith("builtin:capacity")) {
    return "Total guest seats exceed available table capacity.";
  }
  if (conflict === "builtin:wheelchair_spots") {
    return "Too many wheelchair-needing families for the available accessible spots.";
  }
  if (conflict === "builtin:elderly_in_draught") {
    return "Not enough non-draughty tables for all elderly guests.";
  }
  if (conflict === "builtin:arrived_units_fixed") {
    return "Arrived guests cannot be moved to satisfy the remaining rules.";
  }
  const ruleMatch = /^rule:([^\s]+)\s+\(([^)]+)\)$/.exec(conflict);
  if (ruleMatch) {
    const [, ruleId, ruleType] = ruleMatch;
    const rule = rules.find((r) => r.id === ruleId);
    const unitNames = rule
      ? rule.unit_ids.map((uid) => units.find((u) => u.id === uid)?.label ?? "Selected family").join(" & ")
      : "Two families";
    switch (ruleType) {
      case "apart":
        return `Keep apart rule: ${unitNames} cannot share a table.`;
      case "together":
        return `Seat together rule: ${unitNames} must be at the same table.`;
      case "fixed_table":
        return `Pinned table rule: ${unitNames} must stay at their assigned table.`;
      case "avoid_draught":
        return `Avoid draught rule: ${unitNames} cannot sit at a draughty table.`;
      case "near":
        return `Sit nearby rule: ${unitNames} must be within ${rule?.max_distance_m ?? "?"} m.`;
      default:
        return `A ${ruleType} rule for ${unitNames} conflicts with other constraints.`;
    }
  }
  return conflict;
}
