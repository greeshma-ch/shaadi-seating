import math
import re

from core.models import Table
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


def test_aisle_table_labels_are_unique_ordered_and_event42_keeps_ids() -> None:
    base_ev, _ = generate_event(42)
    aisle_ev, _ = generate_aisle_event(42)

    # event-42 must keep label=None so UI falls back to internal IDs
    assert all(t.label is None for t in base_ev.tables)

    # event-hall-v2: all 44 labels unique, non-empty, well-formed A1..D11
    labels = [t.label for t in aisle_ev.tables]
    assert all(isinstance(lbl, str) and re.fullmatch(r"[A-D](?:[1-9]|1[01])", lbl) for lbl in labels)
    assert len(set(labels)) == 44
    assert len({t.id for t in aisle_ev.tables}) == 44

    # Labels increase in order along every row (A -> D) and every column (1 -> 11)
    by_y: dict[float, list[Table]] = {}
    by_x: dict[float, list[Table]] = {}
    for t in aisle_ev.tables:
        by_y.setdefault(t.y, []).append(t)
        by_x.setdefault(t.x, []).append(t)

    assert len(by_y) == 11
    assert len(by_x) == 4
    for y_val, row_tables in sorted(by_y.items()):
        ordered = sorted(row_tables, key=lambda t: t.x)
        cols = [t.label[0] for t in ordered if t.label]
        rows = [int(t.label[1:]) for t in ordered if t.label]
        assert cols == ["A", "B", "C", "D"], f"Row y={y_val} has cols {cols}"
        assert len(set(rows)) == 1

    for x_val, col_tables in sorted(by_x.items()):
        ordered = sorted(col_tables, key=lambda t: t.y)
        cols = [t.label[0] for t in ordered if t.label]
        rows = [int(t.label[1:]) for t in ordered if t.label]
        assert len(set(cols)) == 1
        assert rows == list(range(1, 12)), f"Col x={x_val} has rows {rows}"

    # JSON round-trip preserves label
    restored = Table.from_dict(aisle_ev.tables[0].to_dict())
    assert restored == aisle_ev.tables[0]
