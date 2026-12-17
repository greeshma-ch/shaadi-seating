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
    """Create a scenario where no table has 6 free seats, so a late family of 6 forces moves."""
    return _build_compact_forced_move_demo(seed)


def _build_compact_forced_move_demo(seed: int = 42) -> tuple[Event, Plan, Event]:
    """10 tables of 10 (100 seats), max 2 free seats per table, then +6 late family."""
    from core.models import Table

    tables = [
        Table(id=f"D{i + 1:02d}", x=float(i * 4), y=0.0, capacity=10, wheelchair_spots=1, warmth=1, draught=False, side="shared")
        for i in range(10)
    ]
    # D01: [4, 2, 2] (8 used, 2 free)
    # D02..D05: [5, 3] (8 used, 2 free)
    # D06..D10: [5, 4] (9 used, 1 free)
    # No table has >= 6 free seats; moving the two 2-guest units from D01 to D02/D03 frees 6 seats on D01.
    table_unit_sizes = [
        [4, 2, 2],
        [5, 3], [5, 3], [5, 3], [5, 3],
        [5, 4], [5, 4], [5, 4], [5, 4], [5, 4],
    ]
    units: list[Unit] = []
    assignments: list[tuple[str, str]] = []
    uid_num = 1
    for t_idx, sizes in enumerate(table_unit_sizes):
        for sz in sizes:
            uid = f"DU{uid_num:02d}"
            units.append(Unit(id=uid, label=f"Demo Family {uid_num}", size=sz, code=f"DM{uid_num:04d}"))
            assignments.append((uid, tables[t_idx].id))
            uid_num += 1

    # Mark DU01 (size 4 at D01) as arrived so it stays put while the 2-guest units move.
    units[0] = replace(units[0], status="arrived")
    initial_event = Event(id=f"demo-forced-{seed}", tables=tables, units=units, rules=[])
    initial_plan = Plan(version=1, assignments=assignments, moved=[], stats={})

    late_family = Unit(id="DU_LATE6", label="Late Family of 6", size=6, code="LATE06")
    updated_event = replace(initial_event, units=[*units, late_family])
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
