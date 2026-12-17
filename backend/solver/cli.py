from __future__ import annotations

import sys
from dataclasses import replace
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
for _p in (str(_REPO_ROOT), str(_REPO_ROOT / "backend")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from core.models import Event, Plan, Unit  # noqa: E402
from core.verifier import verify_plan  # noqa: E402
from data.generate import generate_event  # noqa: E402
from solver.model import SolveResult, solve, solve_greedy  # noqa: E402


def build_forced_move_demo(seed: int = 42) -> tuple[Event, Plan, Event]:
    """Use the 400-guest, 44-table event, adding filler units so no table has 6 free seats."""
    event, witness = generate_event(seed)
    unit_sizes = {u.id: u.size for u in event.units}
    used = {t.id: 0 for t in event.tables}
    for uid, tid in witness.assignments:
        used[tid] += unit_sizes[uid]

    filler_units: list[Unit] = []
    filler_assignments: list[tuple[str, str]] = []
    filler_idx = 1
    for t in event.tables:
        while t.capacity - used[t.id] >= 6:
            # Add a 2-guest or 3-guest filler unit so free seats drop below 6
            # while leaving spare seats on the table for consolidation.
            size = min(3, t.capacity - used[t.id] - 3)
            if size < 1:
                size = t.capacity - used[t.id] - 5
            uid = f"U_FILL{filler_idx:02d}"
            filler_units.append(
                Unit(id=uid, label=f"Filler Party {filler_idx}", size=size, side="shared", code=f"FIL{filler_idx:03d}")
            )
            filler_assignments.append((uid, t.id))
            used[t.id] += size
            filler_idx += 1

    # Verify no table has >= 6 free seats
    assert all(t.capacity - used[t.id] < 6 for t in event.tables)

    initial_event = replace(event, units=[*event.units, *filler_units])
    initial_plan = replace(
        witness,
        assignments=[*witness.assignments, *filler_assignments],
    )
    late_family = Unit(id="U_LATE6", label="Late Family of 6", size=6, side="shared", code="LATE06")
    updated_event = replace(initial_event, units=[*initial_event.units, late_family])
    return initial_event, initial_plan, updated_event


def _print_result(label: str, event: Event, res: SolveResult, prev_plan: Plan | None = None) -> None:
    violations = verify_plan(event, res.plan, previous_plan=prev_plan) if res.plan is not None else []
    moves = res.stats.get("guests_moved", 0)
    move_note = "minimal" if res.proven_optimal else "not proven optimal"
    print(f"[{label}]")
    print(f"  status           : {res.status} (proven_optimal={res.proven_optimal})")
    print(f"  solve_time_s     : {res.stats.get('solve_time_s')}")
    print(f"  violations       : {len(violations)}")
    print(f"  preference_score : {res.stats.get('preference_score', 'n/a')}")
    print(f"  guests_moved     : {moves} ({move_note})")


def main() -> None:
    ev, _ = generate_event(42)

    cp_res = solve(ev, time_limit_s=15.0, seed=42)
    _print_result("CP-SAT Initial Solve (400 guests, 44 tables)", ev, cp_res)

    greedy_res = solve_greedy(ev)
    _print_result("Greedy Baseline (largest unit first)", ev, greedy_res)

    _, demo_init_plan, demo_updated_ev = build_forced_move_demo(42)
    demo_res = solve(demo_updated_ev, previous_plan=demo_init_plan, time_limit_s=15.0, seed=42)
    _print_result("CP-SAT Re-solve Demo (late family of 6, no table had 6 free)", demo_updated_ev, demo_res, demo_init_plan)


if __name__ == "__main__":
    main()
