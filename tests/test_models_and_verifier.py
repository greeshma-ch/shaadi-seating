from dataclasses import replace

from core.models import Event, Plan, Rule, Table, Unit
from core.verifier import verify_plan
from data.generate import generate_event


def _base_event(rules: list[Rule] | None = None) -> Event:
    tables = [
        Table(id="T1", x=0.0, y=0.0, capacity=6, wheelchair_spots=1, warmth=2, draught=False, side="bride"),
        Table(id="T2", x=3.0, y=0.0, capacity=6, wheelchair_spots=0, warmth=1, draught=False, side="groom"),
        Table(id="T3", x=20.0, y=0.0, capacity=6, wheelchair_spots=0, warmth=0, draught=True, side="shared"),
    ]
    units = [
        Unit(id="U1", label="Family A", size=3, needs=[], side="bride", code="AAA111", status="expected"),
        Unit(id="U2", label="Family B", size=3, needs=[], side="groom", code="BBB222", status="expected"),
    ]
    return Event(id="ev-test", tables=tables, units=units, rules=rules or [])


def test_models_json_round_trip_preserves_duplicate_assignments() -> None:
    event, witness = generate_event(42)
    assert Event.from_json(event.to_json()) == event
    assert Plan.from_json(witness.to_json()) == witness

    dup_plan = Plan(version=2, assignments=[("U1", "T1"), ("U1", "T2")])
    loaded = Plan.from_json(dup_plan.to_json())
    assert loaded.assignments == [("U1", "T1"), ("U1", "T2")]


def test_generator_is_deterministic_and_feasible() -> None:
    ev1, plan1 = generate_event(42)
    ev2, plan2 = generate_event(42)
    assert ev1 == ev2
    assert plan1 == plan2

    assert len(ev1.tables) == 44
    assert all(t.capacity == 10 for t in ev1.tables)
    assert 110 <= len(ev1.units) <= 130
    assert sum(u.size for u in ev1.units) == 400
    assert len(ev1.rules) == 20
    assert all(u.status == "expected" for u in ev1.units)
    assert any("elderly" in u.needs for u in ev1.units)
    assert any("wheelchair" in u.needs for u in ev1.units)
    assert any(t.draught for t in ev1.tables)
    assert any(t.wheelchair_spots > 0 for t in ev1.tables)
    assert verify_plan(ev1, plan1) == []


def test_late_family_of_six_fits_without_moving_anyone() -> None:
    ev, witness = generate_event(42)
    used_by_table: dict[str, int] = {t.id: 0 for t in ev.tables}
    unit_sizes = {u.id: u.size for u in ev.units}
    for uid, tid in witness.assignments:
        used_by_table[tid] += unit_sizes[uid]

    free_tables = [t for t in ev.tables if t.capacity - used_by_table[t.id] >= 6]
    assert free_tables, "Expected at least one table with >= 6 free seats"

    late_unit = Unit(id="U999", label="Late Family", size=6, needs=[], side="shared", code="LATE99")
    updated_ev = replace(ev, units=[*ev.units, late_unit])
    updated_plan = replace(
        witness,
        version=witness.version + 1,
        assignments=[*witness.assignments, ("U999", free_tables[0].id)],
    )
    assert verify_plan(updated_ev, updated_plan, previous_plan=witness) == []


def test_capacity_pass_and_fail() -> None:
    ev = _base_event()
    assert verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T1")])) == []
    ev_over = replace(
        ev,
        units=[
            Unit(id="U1", label="A", size=4),
            Unit(id="U2", label="B", size=3),
        ],
    )
    codes = [v.code for v in verify_plan(ev_over, Plan(1, [("U1", "T1"), ("U2", "T1")]))]
    assert "capacity" in codes


def test_wheelchair_spots_pass_and_fail() -> None:
    ev = replace(
        _base_event(),
        units=[
            Unit(id="U1", label="WC1", size=2, needs=["wheelchair"]),
            Unit(id="U2", label="WC2", size=2, needs=["wheelchair"]),
        ],
    )
    # T1 has 1 wheelchair spot; placing only U1 at T1 and U2 at another accessible table would pass,
    # while placing U2 at T2 (0 spots) or both at T1 (1 spot) fails.
    ev_two_spots = replace(
        ev,
        tables=[
            Table(id="T1", x=0.0, y=0.0, capacity=6, wheelchair_spots=1, warmth=2, draught=False, side="bride"),
            Table(id="T2", x=3.0, y=0.0, capacity=6, wheelchair_spots=1, warmth=1, draught=False, side="groom"),
        ],
    )
    assert verify_plan(ev_two_spots, Plan(1, [("U1", "T1"), ("U2", "T2")])) == []

    codes = [v.code for v in verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T1")]))]
    assert "wheelchair_spots" in codes


def test_elderly_in_draught_pass_and_fail() -> None:
    ev = replace(
        _base_event(),
        units=[
            Unit(id="U1", label="Elder", size=2, needs=["elderly"]),
            Unit(id="U2", label="Guest", size=2, needs=[]),
        ],
    )
    assert verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T3")])) == []
    codes = [v.code for v in verify_plan(ev, Plan(1, [("U1", "T3"), ("U2", "T1")]))]
    assert "elderly_in_draught" in codes


def test_apart_rule_pass_and_fail() -> None:
    ev = _base_event([Rule(id="R1", type="apart", unit_ids=["U1", "U2"], hard=True)])
    assert verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T2")])) == []
    codes = [v.code for v in verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T1")]))]
    assert "apart" in codes


def test_together_rule_pass_and_fail() -> None:
    ev = _base_event([Rule(id="R1", type="together", unit_ids=["U1", "U2"], hard=True)])
    assert verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T1")])) == []
    codes = [v.code for v in verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T2")]))]
    assert "together" in codes


def test_fixed_table_rule_pass_and_fail() -> None:
    ev = _base_event([Rule(id="R1", type="fixed_table", unit_ids=["U1"], hard=True, table_id="T1")])
    assert verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T2")])) == []
    codes = [v.code for v in verify_plan(ev, Plan(1, [("U1", "T2"), ("U2", "T1")]))]
    assert "fixed_table" in codes


def test_near_rule_pass_and_fail() -> None:
    ev = _base_event([Rule(id="R1", type="near", unit_ids=["U1", "U2"], hard=True, max_distance_m=5.0)])
    assert verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T2")])) == []
    codes = [v.code for v in verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T3")]))]
    assert "near" in codes


def test_avoid_draught_rule_pass_and_fail_and_soft_ignored() -> None:
    ev_hard = _base_event([Rule(id="R1", type="avoid_draught", unit_ids=["U1"], hard=True)])
    assert verify_plan(ev_hard, Plan(1, [("U1", "T1"), ("U2", "T3")])) == []
    codes = [v.code for v in verify_plan(ev_hard, Plan(1, [("U1", "T3"), ("U2", "T1")]))]
    assert "avoid_draught" in codes

    ev_soft = _base_event([
        Rule(id="R1", type="avoid_draught", unit_ids=["U1"], hard=False),
        Rule(id="R2", type="together", unit_ids=["U1", "U2"], hard=False),
        Rule(id="R3", type="near", unit_ids=["U1", "U2"], hard=False, max_distance_m=1.0),
    ])
    assert verify_plan(ev_soft, Plan(1, [("U1", "T3"), ("U2", "T1")])) == []


def test_missing_duplicate_and_unknown_assignments() -> None:
    ev = _base_event()
    assert verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T2")])) == []

    assert "unit_missing" in [v.code for v in verify_plan(ev, Plan(1, [("U1", "T1")]))]
    assert "unit_assigned_twice" in [
        v.code for v in verify_plan(ev, Plan(1, [("U1", "T1"), ("U1", "T2"), ("U2", "T2")]))
    ]
    assert "unknown_unit" in [
        v.code for v in verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T2"), ("U99", "T1")]))
    ]
    assert "unknown_table" in [
        v.code for v in verify_plan(ev, Plan(1, [("U1", "T1"), ("U2", "T99")]))
    ]


def test_arrived_unit_moved_pass_and_fail() -> None:
    ev = replace(
        _base_event(),
        units=[
            Unit(id="U1", label="Arrived", size=2, status="arrived"),
            Unit(id="U2", label="Expected", size=2, status="expected"),
        ],
    )
    prev = Plan(1, [("U1", "T1"), ("U2", "T2")])
    assert verify_plan(ev, Plan(2, [("U1", "T1"), ("U2", "T3")]), previous_plan=prev) == []

    codes = [v.code for v in verify_plan(ev, Plan(2, [("U1", "T2"), ("U2", "T1")]), previous_plan=prev)]
    assert "arrived_unit_moved" in codes
