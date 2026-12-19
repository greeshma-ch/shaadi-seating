from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Any, Literal

from ortools.sat.python import cp_model

from core.models import Event, Plan, Rule, Table, Unit

SolveStatus = Literal["optimal", "feasible", "infeasible", "unknown"]


@dataclass(frozen=True)
class SolveResult:
    """Result returned by `solve` and `solve_greedy`."""

    status: SolveStatus
    proven_optimal: bool
    plan: Plan | None
    stats: dict[str, Any] = field(default_factory=dict)
    conflicts: list[str] = field(default_factory=list)


def _dist(t1: Table, t2: Table) -> float:
    return math.hypot(t1.x - t2.x, t1.y - t2.y)


def _add_constraint_with_optional_assumption(
    constraint: cp_model.Constraint, lit: cp_model.IntVar | None
) -> None:
    if lit is not None:
        constraint.OnlyEnforceIf(lit)


def _build_model(
    event: Event,
    previous_plan: Plan | None,
    with_assumptions: bool = False,
) -> tuple[
    cp_model.CpModel,
    dict[tuple[int, int], cp_model.IntVar],
    dict[int, str],
    int,
    list[cp_model.LinearExpr],
]:
    """Build the CP-SAT model for `event`."""
    model = cp_model.CpModel()
    units = event.units
    tables = event.tables
    unit_idx = {u.id: i for i, u in enumerate(units)}
    table_idx = {t.id: j for j, t in enumerate(tables)}
    prev_map = dict(previous_plan.assignments) if previous_plan is not None else {}

    x: dict[tuple[int, int], cp_model.IntVar] = {
        (i, j): model.NewBoolVar(f"x_{i}_{j}")
        for i in range(len(units))
        for j in range(len(tables))
    }

    for i in range(len(units)):
        model.AddExactlyOne(x[i, j] for j in range(len(tables)))

    assumption_labels: dict[int, str] = {}

    def make_assumption(label: str) -> cp_model.IntVar | None:
        if not with_assumptions:
            return None
        lit = model.NewBoolVar(f"assume_{len(assumption_labels)}")
        model.AddAssumption(lit)
        assumption_labels[lit.Index()] = label
        return lit

    # Built-in 1: total capacity per table
    cap_lit = make_assumption("builtin:capacity (total seats vs table capacities)")
    for j, table in enumerate(tables):
        c = model.Add(sum(units[i].size * x[i, j] for i in range(len(units))) <= table.capacity)
        _add_constraint_with_optional_assumption(c, cap_lit)

    # Built-in 2: wheelchair spots (1 per wheelchair unit)
    wc_units = [i for i, u in enumerate(units) if "wheelchair" in u.needs]
    if wc_units:
        wc_lit = make_assumption("builtin:wheelchair_spots")
        for j, table in enumerate(tables):
            c = model.Add(sum(x[i, j] for i in wc_units) <= table.wheelchair_spots)
            _add_constraint_with_optional_assumption(c, wc_lit)

    # Built-in 3: elderly not in draught
    elderly_units = [i for i, u in enumerate(units) if "elderly" in u.needs]
    draught_tables = [j for j, t in enumerate(tables) if t.draught]
    if elderly_units and draught_tables:
        eld_lit = make_assumption("builtin:elderly_in_draught")
        for i in elderly_units:
            for j in draught_tables:
                c = model.Add(x[i, j] == 0)
                _add_constraint_with_optional_assumption(c, eld_lit)

    # Built-in 4: arrived units never move
    if previous_plan is not None:
        arrived_pairs = [
            (i, table_idx[prev_map[u.id]])
            for i, u in enumerate(units)
            if u.status == "arrived" and u.id in prev_map and prev_map[u.id] in table_idx
        ]
        if arrived_pairs:
            arr_lit = make_assumption("builtin:arrived_units_fixed")
            for i, j in arrived_pairs:
                c = model.Add(x[i, j] == 1)
                _add_constraint_with_optional_assumption(c, arr_lit)

    # Hard rules
    for rule in event.rules:
        if not rule.hard:
            continue
        r_lit = make_assumption(f"rule:{rule.id} ({rule.type})")
        r_units = [unit_idx[uid] for uid in rule.unit_ids if uid in unit_idx]

        if rule.type == "apart":
            for j in range(len(tables)):
                if len(r_units) > 1:
                    c = model.Add(sum(x[i, j] for i in r_units) <= 1)
                    _add_constraint_with_optional_assumption(c, r_lit)

        elif rule.type == "together":
            if len(r_units) > 1:
                u0 = r_units[0]
                for uk in r_units[1:]:
                    for j in range(len(tables)):
                        c = model.Add(x[u0, j] == x[uk, j])
                        _add_constraint_with_optional_assumption(c, r_lit)

        elif rule.type == "fixed_table":
            if rule.table_id is None or rule.table_id not in table_idx:
                if r_lit is not None:
                    model.Add(r_lit == 0)
                else:
                    model.Add(0 == 1)
            else:
                tj = table_idx[rule.table_id]
                for i in r_units:
                    c = model.Add(x[i, tj] == 1)
                    _add_constraint_with_optional_assumption(c, r_lit)

        elif rule.type == "avoid_draught":
            for i in r_units:
                for j in draught_tables:
                    c = model.Add(x[i, j] == 0)
                    _add_constraint_with_optional_assumption(c, r_lit)

        elif rule.type == "near":
            max_dist = rule.max_distance_m if rule.max_distance_m is not None else 0.0
            for a in range(len(r_units)):
                u1 = r_units[a]
                for b in range(a + 1, len(r_units)):
                    u2 = r_units[b]
                    for j1, t1 in enumerate(tables):
                        for j2, t2 in enumerate(tables):
                            if _dist(t1, t2) > max_dist:
                                c = model.Add(x[u1, j1] + x[u2, j2] <= 1)
                                _add_constraint_with_optional_assumption(c, r_lit)

    # Soft preferences & move penalty (skipped during infeasibility diagnosis)
    pref_terms: list[cp_model.LinearExpr] = []
    max_total_pref = 0

    if not with_assumptions:
        # 1. Warmth for elderly (0..2 -> weight 2, max 4 per elderly unit)
        for i in elderly_units:
            max_total_pref += 4
            for j, table in enumerate(tables):
                if table.warmth > 0:
                    pref_terms.append(2 * table.warmth * x[i, j])

        # 2. Side preference (+5 matching side, +2 shared table, 0 opposite side)
        for i, unit in enumerate(units):
            if unit.side != "shared":
                max_total_pref += 5
                for j, table in enumerate(tables):
                    if table.side == unit.side:
                        pref_terms.append(5 * x[i, j])
                    elif table.side == "shared":
                        pref_terms.append(2 * x[i, j])

        # 3. Soft rules
        for rule in event.rules:
            if rule.hard:
                continue
            r_units = [unit_idx[uid] for uid in rule.unit_ids if uid in unit_idx]
            if rule.type == "avoid_draught":
                for i in r_units:
                    max_total_pref += 3
                    for j, table in enumerate(tables):
                        if not table.draught:
                            pref_terms.append(3 * x[i, j])
            elif rule.type == "fixed_table" and rule.table_id in table_idx:
                tj = table_idx[rule.table_id]
                for i in r_units:
                    max_total_pref += 4
                    pref_terms.append(4 * x[i, tj])
            elif rule.type == "together" and len(r_units) > 1:
                max_total_pref += 5
                same_vars = [model.NewBoolVar(f"soft_tog_{rule.id}_{j}") for j in range(len(tables))]
                for j in range(len(tables)):
                    for i in r_units:
                        model.Add(same_vars[j] <= x[i, j])
                model.Add(sum(same_vars) <= 1)
                pref_terms.append(5 * sum(same_vars))
            elif rule.type == "near" and len(r_units) > 1:
                max_dist = rule.max_distance_m if rule.max_distance_m is not None else 0.0
                for a in range(len(r_units)):
                    u1 = r_units[a]
                    for b in range(a + 1, len(r_units)):
                        u2 = r_units[b]
                        max_total_pref += 4
                        near_var = model.NewBoolVar(f"soft_near_{rule.id}_{a}_{b}")
                        for j1, t1 in enumerate(tables):
                            for j2, t2 in enumerate(tables):
                                if _dist(t1, t2) > max_dist:
                                    model.Add(x[u1, j1] + x[u2, j2] <= 1).OnlyEnforceIf(near_var)
                        pref_terms.append(4 * near_var)

        # Move penalty: 1 moved guest strictly outweighs all preference rewards combined.
        move_penalty_per_guest = max_total_pref + 1
        obj_terms: list[cp_model.LinearExpr] = list(pref_terms)
        if previous_plan is not None:
            for i, unit in enumerate(units):
                prev_tid = prev_map.get(unit.id)
                if prev_tid is not None and prev_tid in table_idx:
                    pj = table_idx[prev_tid]
                    moved_var = 1 - x[i, pj]
                    obj_terms.append(-move_penalty_per_guest * unit.size * moved_var)
                    for j in range(len(tables)):
                        model.AddHint(x[i, j], 1 if j == pj else 0)

        model.Maximize(sum(obj_terms) if obj_terms else 0)

    return model, x, assumption_labels, max_total_pref, pref_terms


def _diagnose_infeasibility(
    event: Event,
    previous_plan: Plan | None,
    remaining_s: float,
    seed: int,
) -> list[str]:
    """Re-run with assumption literals and single worker within remaining time budget."""
    if remaining_s <= 0.05:
        return ["Infeasibility cause not identified within time limit"]

    diag_model, _, assumption_labels, _, _ = _build_model(
        event, previous_plan, with_assumptions=True
    )
    diag_solver = cp_model.CpSolver()
    diag_solver.parameters.max_time_in_seconds = remaining_s
    diag_solver.parameters.num_search_workers = 1
    diag_solver.parameters.random_seed = seed

    diag_status = diag_solver.Solve(diag_model)
    if diag_status != cp_model.INFEASIBLE:
        return ["Infeasibility cause not identified within time limit"]

    core_indices = diag_solver.SufficientAssumptionsForInfeasibility()
    conflicts = [
        assumption_labels[idx]
        for idx in core_indices
        if idx in assumption_labels
    ]
    return conflicts or ["Infeasibility cause not identified within time limit"]


def solve(
    event: Event,
    previous_plan: Plan | None = None,
    time_limit_s: float = 15.0,
    seed: int = 42,
    num_workers: int | None = None,
) -> SolveResult:
    """Solve the seating assignment problem using OR-Tools CP-SAT."""
    start = time.monotonic()
    deadline = start + time_limit_s

    model, x, _, max_total_pref, pref_terms = _build_model(
        event, previous_plan, with_assumptions=False
    )

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = max(0.01, deadline - time.monotonic())
    solver.parameters.random_seed = seed
    if num_workers is not None:
        solver.parameters.num_search_workers = max(1, num_workers)

    cp_status = solver.Solve(model)
    elapsed = time.monotonic() - start

    if cp_status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        proven_optimal = cp_status == cp_model.OPTIMAL
        status: SolveStatus = "optimal" if proven_optimal else "feasible"
        prev_map = dict(previous_plan.assignments) if previous_plan is not None else {}

        assignments: list[tuple[str, str]] = []
        moved_units: list[str] = []
        guests_moved = 0

        for i, unit in enumerate(event.units):
            assigned_tid = next(
                event.tables[j].id
                for j in range(len(event.tables))
                if solver.Value(x[i, j]) == 1
            )
            assignments.append((unit.id, assigned_tid))
            if unit.id in prev_map and prev_map[unit.id] != assigned_tid:
                moved_units.append(unit.id)
                guests_moved += unit.size

        pref_score = sum(int(solver.Value(term)) for term in pref_terms)
        next_version = (previous_plan.version + 1) if previous_plan is not None else 1
        stats = {
            "status": status,
            "proven_optimal": proven_optimal,
            "solve_time_s": round(elapsed, 4),
            "guests_moved": guests_moved,
            "units_moved": len(moved_units),
            "preference_score": pref_score,
            "max_preference_score": max_total_pref,
        }
        plan = Plan(
            version=next_version,
            assignments=assignments,
            moved=moved_units,
            stats=stats,
        )
        return SolveResult(
            status=status,
            proven_optimal=proven_optimal,
            plan=plan,
            stats=stats,
        )

    if cp_status == cp_model.INFEASIBLE:
        remaining = deadline - time.monotonic()
        conflicts = _diagnose_infeasibility(event, previous_plan, remaining, seed)
        total_elapsed = time.monotonic() - start
        return SolveResult(
            status="infeasible",
            proven_optimal=False,
            plan=None,
            stats={
                "status": "infeasible",
                "proven_optimal": False,
                "solve_time_s": round(total_elapsed, 4),
            },
            conflicts=conflicts,
        )

    # Timeout or model error -> never treat as infeasible
    return SolveResult(
        status="unknown",
        proven_optimal=False,
        plan=None,
        stats={
            "status": "unknown",
            "proven_optimal": False,
            "solve_time_s": round(elapsed, 4),
        },
    )


def solve_greedy(event: Event, previous_plan: Plan | None = None) -> SolveResult:
    """Greedy largest-unit-first baseline for comparison."""
    start = time.monotonic()
    prev_map = dict(previous_plan.assignments) if previous_plan is not None else {}
    table_by_id = {t.id: t for t in event.tables}
    used_seats = {t.id: 0 for t in event.tables}
    used_wc = {t.id: 0 for t in event.tables}

    hard_apart: list[set[str]] = [
        set(r.unit_ids) for r in event.rules if r.hard and r.type == "apart"
    ]
    hard_fixed: dict[str, str] = {}
    for r in event.rules:
        if r.hard and r.type == "fixed_table" and r.table_id is not None:
            for uid in r.unit_ids:
                hard_fixed[uid] = r.table_id
    hard_no_draught: set[str] = {
        uid for r in event.rules if r.hard and r.type == "avoid_draught" for uid in r.unit_ids
    }

    ordered = sorted(
        event.units,
        key=lambda u: (u.status != "arrived", u.id not in hard_fixed, -u.size, u.id),
    )
    placed_at: dict[str, str] = {}
    units_at: dict[str, set[str]] = {t.id: set() for t in event.tables}

    for unit in ordered:
        needs_wc = "wheelchair" in unit.needs
        no_draught = "elderly" in unit.needs or unit.id in hard_no_draught

        def can_place(t: Table) -> bool:
            if used_seats[t.id] + unit.size > t.capacity:
                return False
            if needs_wc and used_wc[t.id] + 1 > t.wheelchair_spots:
                return False
            if no_draught and t.draught:
                return False
            if unit.id in hard_fixed and t.id != hard_fixed[unit.id]:
                return False
            for group in hard_apart:
                if unit.id in group and (units_at[t.id] & group):
                    return False
            return True

        chosen: Table | None = None
        if unit.id in prev_map and prev_map[unit.id] in table_by_id:
            prev_t = table_by_id[prev_map[unit.id]]
            if unit.status == "arrived" or can_place(prev_t):
                chosen = prev_t
        if chosen is None:
            for t in event.tables:
                if can_place(t):
                    chosen = t
                    break
        if chosen is None:
            return SolveResult(
                status="unknown",
                proven_optimal=False,
                plan=None,
                stats={"status": "unknown", "solve_time_s": round(time.monotonic() - start, 4)},
            )

        placed_at[unit.id] = chosen.id
        units_at[chosen.id].add(unit.id)
        used_seats[chosen.id] += unit.size
        if needs_wc:
            used_wc[chosen.id] += 1

    assignments = [(u.id, placed_at[u.id]) for u in event.units]
    moved_units = [u.id for u in event.units if u.id in prev_map and prev_map[u.id] != placed_at[u.id]]
    guests_moved = sum(u.size for u in event.units if u.id in moved_units)
    elapsed = time.monotonic() - start
    stats = {
        "status": "feasible",
        "proven_optimal": False,
        "solve_time_s": round(elapsed, 4),
        "guests_moved": guests_moved,
        "units_moved": len(moved_units),
    }
    return SolveResult(
        status="feasible",
        proven_optimal=False,
        plan=Plan(
            version=(previous_plan.version + 1) if previous_plan is not None else 1,
            assignments=assignments,
            moved=moved_units,
            stats=stats,
        ),
        stats=stats,
    )
