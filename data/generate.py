from __future__ import annotations

import math
import random
import sys
from pathlib import Path

# Allow running `python data/generate.py` directly from repo root.
_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT / "backend"))

from core.models import Event, NeedType, Plan, Rule, Table, Unit  # noqa: E402

_SYNTHETIC_SURNAMES = [
    "Kapoor", "Mehta", "Sharma", "Verma", "Nair", "Iyer", "Rao", "Patel",
    "Joshi", "Malhotra", "Bhatia", "Sethi", "Khanna", "Chopra", "Bansal",
    "Agarwal", "Kulkarni", "Deshmukh", "Menon", "Pillai", "Reddy", "Gupta",
    "Saxena", "Tiwari", "Pandey", "Mishra", "Chauhan", "Rathore", "Singhal", "Goel",
]

_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _make_tables() -> list[Table]:
    """Create 44 tables of capacity 10 on a 4x11 venue grid (metres)."""
    tables: list[Table] = []
    idx = 1
    for row in range(4):
        for col in range(11):
            table_id = f"T{idx:02d}"
            x = 2.0 + col * 4.0
            y = 2.0 + row * 4.0
            side = "bride" if col < 5 else ("shared" if col == 5 else "groom")
            # Perimeter tables along top/bottom edges at ends can be draughty; keep T44 non-draught.
            draught = (row in (0, 3) and col in (0, 1, 9, 10)) and table_id != "T44"
            warmth = 0 if draught else (2 if row in (1, 2) and 3 <= col <= 7 else 1)
            wheelchair_spots = 2 if (row in (1, 2) and col in (1, 3, 5, 7, 9)) or table_id == "T44" else (
                1 if (row == 0 and col in (2, 4, 6, 8)) else 0
            )
            tables.append(
                Table(
                    id=table_id,
                    x=x,
                    y=y,
                    capacity=10,
                    wheelchair_spots=wheelchair_spots,
                    warmth=warmth,
                    draught=draught,
                    side=side,
                )
            )
            idx += 1
    return tables


def _partition_400_guests(rng: random.Random) -> list[int]:
    """Generate ~120 unit sizes (1..5) summing to exactly 400 guests."""
    sizes: list[int] = []
    remaining = 400
    target_units = 120
    while remaining > 0:
        units_left = max(1, target_units - len(sizes))
        if remaining <= 5 and units_left == 1:
            sizes.append(remaining)
            remaining = 0
            break
        avg = remaining / units_left
        if avg >= 4.0:
            choices = [3, 4, 5]
        elif avg <= 2.2:
            choices = [1, 2, 3]
        else:
            choices = [2, 3, 4, 5]
        size = min(remaining, rng.choice(choices))
        sizes.append(size)
        remaining -= size
    rng.shuffle(sizes)
    return sizes


def _unique_codes(rng: random.Random, count: int) -> list[str]:
    codes: set[str] = set()
    ordered: list[str] = []
    while len(ordered) < count:
        code = "".join(rng.choice(_CODE_ALPHABET) for _ in range(6))
        if code not in codes:
            codes.add(code)
            ordered.append(code)
    return ordered


def _make_units(rng: random.Random) -> list[Unit]:
    sizes = _partition_400_guests(rng)
    codes = _unique_codes(rng, len(sizes))
    indices = list(range(len(sizes)))
    rng.shuffle(indices)

    wheelchair_indices = set(indices[:8])
    elderly_indices = set(indices[6:24])  # 18 elderly units, 2 overlap with wheelchair

    units: list[Unit] = []
    for i, size in enumerate(sizes):
        needs: list[NeedType] = []
        if i in wheelchair_indices:
            needs.append("wheelchair")
        if i in elderly_indices:
            needs.append("elderly")
        surname = _SYNTHETIC_SURNAMES[i % len(_SYNTHETIC_SURNAMES)]
        side = rng.choice(["bride", "groom", "shared"])
        units.append(
            Unit(
                id=f"U{i + 1:03d}",
                label=f"{surname} Party {i + 1}",
                size=size,
                needs=needs,
                side=side,
                code=codes[i],
                status="expected",
            )
        )
    return units


def _build_witness_plan(
    rng: random.Random, tables: list[Table], units: list[Unit]
) -> Plan:
    """Assign every unit to a valid table, leaving >=6 free seats on T44."""
    table_by_id = {t.id: t for t in tables}
    used_seats = {t.id: 0 for t in tables}
    used_wc = {t.id: 0 for t in tables}
    # Reserve 6 seats on T44 so a late family of 6 fits without moving anyone.
    reserved_capacity = {t.id: (4 if t.id == "T44" else t.capacity) for t in tables}

    # Place most constrained units first: wheelchair+elderly, wheelchair, elderly, largest first.
    ordered_units = sorted(
        units,
        key=lambda u: (
            "wheelchair" not in u.needs,
            "elderly" not in u.needs,
            -u.size,
            u.id,
        ),
    )

    assignments_map: dict[str, str] = {}
    for unit in ordered_units:
        needs_wc = "wheelchair" in unit.needs
        needs_non_draught = "elderly" in unit.needs

        candidates = [
            t
            for t in tables
            if used_seats[t.id] + unit.size <= reserved_capacity[t.id]
            and (not needs_wc or used_wc[t.id] + 1 <= t.wheelchair_spots)
            and (not needs_non_draught or not t.draught)
        ]
        if not candidates:
            # Fallback to full capacity on T44 only if needed (should not happen with 434 seats for 400 guests).
            candidates = [
                t
                for t in tables
                if used_seats[t.id] + unit.size <= t.capacity
                and (not needs_wc or used_wc[t.id] + 1 <= t.wheelchair_spots)
                and (not needs_non_draught or not t.draught)
            ]
        if not candidates:
            raise RuntimeError(f"Could not place unit {unit.id} in witness plan")

        # Prefer matching side when available, then randomize among top candidates.
        same_side = [t for t in candidates if t.side == unit.side]
        pool = same_side if same_side else candidates
        chosen = rng.choice(pool)
        assignments_map[unit.id] = chosen.id
        used_seats[chosen.id] += unit.size
        if needs_wc:
            used_wc[chosen.id] += 1

    # Preserve unit order in assignments list.
    assignments = [(u.id, assignments_map[u.id]) for u in units]
    stats = {
        "total_guests": sum(u.size for u in units),
        "total_units": len(units),
        "tables_used": len({t_id for _, t_id in assignments}),
        "witness_max_t44_used": used_seats[table_by_id["T44"].id],
    }
    return Plan(version=1, assignments=assignments, moved=[], stats=stats)


def _derive_rules(
    rng: random.Random, tables: list[Table], units: list[Unit], witness: Plan
) -> list[Rule]:
    """Derive 20 rules satisfied by the witness plan."""
    table_by_id = {t.id: t for t in tables}
    unit_to_table = dict(witness.assignments)
    by_table: dict[str, list[str]] = {}
    for uid, tid in witness.assignments:
        by_table.setdefault(tid, []).append(uid)

    rules: list[Rule] = []
    rule_idx = 1

    def next_id() -> str:
        nonlocal rule_idx
        rid = f"R{rule_idx:02d}"
        rule_idx += 1
        return rid

    # 1. 4 hard together rules (pairs sharing a table in witness)
    multi_tables = [uids for uids in by_table.values() if len(uids) >= 2]
    rng.shuffle(multi_tables)
    for uids in multi_tables[:4]:
        pair = rng.sample(uids, 2)
        rules.append(Rule(id=next_id(), type="together", unit_ids=pair, hard=True))

    # 2. 4 hard apart rules (pairs at different tables in witness)
    unit_ids = [u.id for u in units]
    apart_count = 0
    while apart_count < 4:
        u1, u2 = rng.sample(unit_ids, 2)
        if unit_to_table[u1] != unit_to_table[u2]:
            rules.append(Rule(id=next_id(), type="apart", unit_ids=[u1, u2], hard=True))
            apart_count += 1

    # 3. 4 fixed_table rules (3 hard, 1 soft)
    fixed_units = rng.sample(unit_ids, 4)
    for i, uid in enumerate(fixed_units):
        rules.append(
            Rule(
                id=next_id(),
                type="fixed_table",
                unit_ids=[uid],
                hard=(i < 3),
                table_id=unit_to_table[uid],
            )
        )

    # 4. 4 avoid_draught rules (3 hard, 1 soft) on units seated at non-draught tables
    non_draught_units = [u.id for u in units if not table_by_id[unit_to_table[u.id]].draught]
    for i, uid in enumerate(rng.sample(non_draught_units, 4)):
        rules.append(
            Rule(
                id=next_id(),
                type="avoid_draught",
                unit_ids=[uid],
                hard=(i < 3),
            )
        )

    # 5. 4 near rules (2 hard, 2 soft)
    near_count = 0
    while near_count < 4:
        u1, u2 = rng.sample(unit_ids, 2)
        t1 = table_by_id[unit_to_table[u1]]
        t2 = table_by_id[unit_to_table[u2]]
        dist = math.hypot(t1.x - t2.x, t1.y - t2.y)
        if dist <= 8.5:
            rules.append(
                Rule(
                    id=next_id(),
                    type="near",
                    unit_ids=[u1, u2],
                    hard=(near_count < 2),
                    max_distance_m=round(max(dist + 0.5, 4.0), 1),
                )
            )
            near_count += 1

    return rules


def generate_event(seed: int = 42) -> tuple[Event, Plan]:
    """Generate a deterministic, feasible wedding seating Event and witness Plan."""
    rng = random.Random(seed)
    tables = _make_tables()
    units = _make_units(rng)
    witness_plan = _build_witness_plan(rng, tables, units)
    rules = _derive_rules(rng, tables, units, witness_plan)
    event = Event(id=f"event-{seed}", tables=tables, units=units, rules=rules)
    return event, witness_plan


def _make_aisle_tables(base_tables: list[Table]) -> list[Table]:
    """Remap the 44 base tables onto 4 cols x 11 rows with a 3m central aisle at x=9..12.

    - Bride columns: x=3.0, x=7.0; Groom columns: x=14.0, x=18.0.
    - Rows 0..4 at y=2..18, cross aisle at y=20..22, rows 5..10 at y=24..44.
    - Shared tables (4) go to the two inner columns (x=7.0, x=14.0) nearest the central aisle.
    - Draughty count (7) is preserved, assigned to the 7 tables nearest the main entrance doors (10.5, 47.0).
    - Accessible wheelchair_spots are placed in the inner columns nearest the entrance wherever possible.
    """
    from dataclasses import replace

    rows_y = [2.0, 6.0, 10.0, 14.0, 18.0, 24.0, 28.0, 32.0, 36.0, 40.0, 44.0]
    left_slots = [(x, y) for y in rows_y for x in (7.0, 3.0)]   # 22 slots (inner col first)
    right_slots = [(x, y) for y in rows_y for x in (14.0, 18.0)]  # 22 slots (inner col first)

    bride_tables = [t for t in base_tables if t.side == "bride"]
    groom_tables = [t for t in base_tables if t.side == "groom"]
    shared_tables = [t for t in base_tables if t.side == "shared"]
    assert len(bride_tables) == 20 and len(groom_tables) == 20 and len(shared_tables) == 4

    left_group = bride_tables + shared_tables[:2]   # 22
    right_group = groom_tables + shared_tables[2:]  # 22

    # Order slots so accessible tables (sorted by wheelchair_spots desc) get inner-column,
    # entrance-nearest slots first (highest y, inner x in {7.0, 14.0}).
    def slot_priority(slot: tuple[float, float]) -> tuple[int, float]:
        x, y = slot
        is_inner = 0 if x in (7.0, 14.0) else 1
        return (is_inner, -y)

    left_slots_ordered = sorted(left_slots, key=slot_priority)
    right_slots_ordered = sorted(right_slots, key=slot_priority)

    left_tables_ordered = sorted(left_group, key=lambda t: (-t.wheelchair_spots, t.id))
    right_tables_ordered = sorted(right_group, key=lambda t: (-t.wheelchair_spots, t.id))

    remapped: list[Table] = []
    for tbl, (x, y) in zip(left_tables_ordered, left_slots_ordered):
        remapped.append(replace(tbl, x=x, y=y))
    for tbl, (x, y) in zip(right_tables_ordered, right_slots_ordered):
        remapped.append(replace(tbl, x=x, y=y))

    # Assign draught to the 7 tables nearest the main entrance doors (9.2, 47.0) & (11.8, 47.0)
    draught_count = sum(1 for t in base_tables if t.draught)
    doors = [(9.2, 47.0), (11.8, 47.0)]

    def door_dist(t: Table) -> float:
        return min(math.hypot(t.x - dx, t.y - dy) for dx, dy in doors)

    nearest_ids = {t.id for t in sorted(remapped, key=door_dist)[:draught_count]}
    col_letters = {3.0: "A", 7.0: "B", 14.0: "C", 18.0: "D"}
    row_numbers = {y: idx + 1 for idx, y in enumerate(rows_y)}
    final_tables = [
        replace(
            t,
            draught=(t.id in nearest_ids),
            warmth=(0 if t.id in nearest_ids else t.warmth),
            label=f"{col_letters[t.x]}{row_numbers[t.y]}",
        )
        for t in remapped
    ]
    return sorted(final_tables, key=lambda t: t.id)


def generate_aisle_event(seed: int = 42, event_id: str = "event-hall-v2") -> tuple[Event, Plan]:
    """Generate the 4x11 central-aisle layout event with witness plan and recomputed rules."""
    rng = random.Random(seed)
    tables = _make_aisle_tables(_make_tables())
    units = _make_units(rng)
    witness_plan = _build_witness_plan(rng, tables, units)
    rules = _derive_rules(rng, tables, units, witness_plan)
    event = Event(id=event_id, tables=tables, units=units, rules=rules)
    return event, witness_plan


if __name__ == "__main__":
    ev, plan = generate_event(42)
    print(
        f"Event {ev.id}: {len(ev.tables)} tables, "
        f"{len(ev.units)} units, {sum(u.size for u in ev.units)} guests, "
        f"{len(ev.rules)} rules"
    )
