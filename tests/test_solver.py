import ast
from dataclasses import replace
from pathlib import Path

from core.models import Event, Plan, Rule, Table, Unit
from core.verifier import verify_plan
from data.generate import generate_event
from solver.cli import build_forced_move_demo
from solver.model import solve, solve_greedy


def test_model_never_imports_verifier() -> None:
    model_path = Path(__file__).resolve().parent.parent / "backend" / "solver" / "model.py"
    tree = ast.parse(model_path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                assert "verifier" not in alias.name
        elif isinstance(node, ast.ImportFrom):
            assert node.module is None or "verifier" not in node.module


def test_solver_zero_violations_across_20_seeds() -> None:
    for seed in range(1, 21):
        event, _ = generate_event(seed)
        res = solve(event, time_limit_s=15.0, seed=seed)
        assert res.status in ("optimal", "feasible"), f"seed {seed} returned {res.status}"
        assert res.plan is not None
        assert verify_plan(event, res.plan) == [], f"seed {seed} had violations"


def test_greedy_baseline_runs_on_sample_event() -> None:
    event, _ = generate_event(42)
    res = solve_greedy(event)
    assert res.status == "feasible"
    assert res.plan is not None
    assert not res.proven_optimal


def test_arrived_units_stay_put_on_resolve() -> None:
    event, witness = generate_event(42)
    # Mark first 5 units as arrived
    updated_units = [
        replace(u, status="arrived") if i < 5 else u
        for i, u in enumerate(event.units)
    ]
    late_unit = Unit(id="U_LATE", label="Late Party", size=6, side="shared", code="LATE01")
    updated_event = replace(event, units=[*updated_units, late_unit])

    res = solve(updated_event, previous_plan=witness, time_limit_s=15.0, seed=42)
    assert res.status in ("optimal", "feasible")
    assert res.plan is not None
    assert verify_plan(updated_event, res.plan, previous_plan=witness) == []

    prev_map = dict(witness.assignments)
    curr_map = dict(res.plan.assignments)
    for u in updated_units[:5]:
        assert curr_map[u.id] == prev_map[u.id]


def test_minimal_moves_hand_checkable_case() -> None:
    tables = [
        Table(id="T1", x=0.0, y=0.0, capacity=6, wheelchair_spots=0, warmth=2, draught=False, side="bride"),
        Table(id="T2", x=4.0, y=0.0, capacity=6, wheelchair_spots=0, warmth=0, draught=False, side="groom"),
    ]
    units = [
        Unit(id="U1", label="A", size=2, side="bride", code="AAA111"),
        Unit(id="U2", label="B", size=2, side="bride", code="BBB222"),
        Unit(id="U3", label="C", size=4, side="groom", code="CCC333"),
    ]
    prev = Plan(version=1, assignments=[("U1", "T1"), ("U2", "T1"), ("U3", "T2")])

    # Add U4 (size 4): moving 1 of {U1, U2} (2 guests) to T2 frees 4 seats on T1 for U4.
    new_units = [*units, Unit(id="U4", label="D", size=4, side="bride", code="DDD444")]
    event = Event(id="mini", tables=tables, units=new_units, rules=[])

    res = solve(event, previous_plan=prev, time_limit_s=15.0, seed=42)
    assert res.status == "optimal"
    assert res.proven_optimal is True
    assert res.plan is not None
    assert res.stats["guests_moved"] == 2
    assert verify_plan(event, res.plan, previous_plan=prev) == []


def test_infeasible_names_conflicting_rules_and_builtin_capacity() -> None:
    tables = [
        Table(id="T1", x=0.0, y=0.0, capacity=10, wheelchair_spots=0, warmth=1, draught=False, side="shared"),
        Table(id="T2", x=4.0, y=0.0, capacity=10, wheelchair_spots=0, warmth=1, draught=False, side="shared"),
    ]
    units = [
        Unit(id="U1", label="A", size=2, code="AAA111"),
        Unit(id="U2", label="B", size=2, code="BBB222"),
    ]
    rules = [
        Rule(id="R_TOG", type="together", unit_ids=["U1", "U2"], hard=True),
        Rule(id="R_APT", type="apart", unit_ids=["U1", "U2"], hard=True),
    ]
    ev_rules = Event(id="inf-rules", tables=tables, units=units, rules=rules)
    res_rules = solve(ev_rules, time_limit_s=15.0, seed=42)
    assert res_rules.status == "infeasible"
    assert res_rules.plan is None
    joined = " ".join(res_rules.conflicts)
    assert "R_TOG" in joined and "R_APT" in joined

    # Total capacity exceeded
    ev_cap = Event(
        id="inf-cap",
        tables=[tables[0]],
        units=[Unit(id="U1", label="A", size=6), Unit(id="U2", label="B", size=6)],
        rules=[],
    )
    res_cap = solve(ev_cap, time_limit_s=15.0, seed=42)
    assert res_cap.status == "infeasible"
    assert any("builtin:capacity" in c for c in res_cap.conflicts)


def test_demo_forced_move_scenario_solves() -> None:
    _, init_plan, updated_event = build_forced_move_demo(42)
    res = solve(updated_event, previous_plan=init_plan, time_limit_s=15.0, seed=42)
    assert res.status in ("optimal", "feasible")
    assert res.plan is not None
    assert res.stats["guests_moved"] > 0
    assert verify_plan(updated_event, res.plan, previous_plan=init_plan) == []
