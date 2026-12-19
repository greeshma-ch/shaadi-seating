export interface Table {
  id: string;
  label?: string | null;
  x: number;
  y: number;
  capacity: number;
  wheelchair_spots: number;
  warmth: number;
  draught: boolean;
  side: string;
}

export interface Unit {
  id: string;
  label: string;
  size: number;
  needs: Array<"wheelchair" | "elderly">;
  side: string;
  status: "expected" | "arrived";
}

export interface Rule {
  id: string;
  type: "apart" | "together" | "avoid_draught" | "fixed_table" | "near";
  unit_ids: string[];
  hard: boolean;
  table_id?: string | null;
  max_distance_m?: number | null;
  note?: string | null;
}

export interface Plan {
  version: number;
  assignments: Array<[string, string]>;
  moved: string[];
  stats: Record<string, unknown>;
}

export interface EventOverview {
  eventId: string;
  tables: Table[];
  units: Unit[];
  rules: Rule[];
  plan: Plan | null;
}

export interface MoveDetail {
  unitId: string;
  label: string;
  size: number;
  fromTable: string;
  toTable: string;
}

export interface AddedUnit {
  unitId: string;
  label: string;
  size: number;
  toTable: string;
}

export interface SolveStatusResponse {
  eventId: string;
  runId: string;
  executionStatus: "RUNNING" | "SUCCEEDED" | "FAILED" | "TIMED_OUT" | "ABORTED";
  runStatus: "running" | "saved" | "infeasible" | "timeout" | "failed" | "stale" | "optimal" | "feasible" | null;
  stage?: string | null;
  savedVersion?: number | null;
  conflicts?: string[];
  stats?: Record<string, unknown>;
  movedDetails?: MoveDetail[];
  addedUnits?: AddedUnit[];
  guestsMoved?: number;
}
