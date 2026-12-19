import math

from core.verifier import verify_plan
from data.generate import generate_aisle_event, generate_event
from solver.model import solve


def test_aisle_event_preserves_counts_is_feasible_and_solves() -> None:
    base_ev, _ = generate_event(42)
    aisle_ev, witness = generate_aisle_event(42)

    assert aisle_ev.id == "event-hall-v2"
    assert len(aisle_ev.tables) == 44
    assert sum(u.size for u in aisle_ev.units) == 400

    # Side counts preserved
    for side in ("bride", "groom", "shared"):
        assert sum(1 for t in aisle_ev.tables if t.side == side) == sum(
            1 for t in base_ev.tables if t.side == side
        )

    # Draught count preserved
    assert sum(1 for t in aisle_ev.tables if t.draught) == sum(
        1 for t in base_ev.tables if t.draught
    )

    # Accessible counts preserved and placed in inner columns nearest entrance
    assert sum(t.wheelchair_spots for t in aisle_ev.tables) == sum(
        t.wheelchair_spots for t in base_ev.tables
    )
    for t in aisle_ev.tables:
        if t.wheelchair_spots > 0:
            assert t.x in (7.0, 14.0)

    # Witness plan has 0 violations
    assert verify_plan(aisle_ev, witness) == []

    # Real solver finds 0-violation solution
    res = solve(aisle_ev, time_limit_s=15.0, seed=42)
    assert res.status in ("optimal", "feasible")
    assert res.plan is not None
    assert verify_plan(aisle_ev, res.plan) == []
