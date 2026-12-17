from __future__ import annotations

import math
from dataclasses import dataclass

from core.models import Event, Plan, Rule, Table, Unit


@dataclass(frozen=True)
class Violation:
    """A single hard-rule or structural violation found in a seating plan."""

    code: str
    message: str
    rule_id: str | None = None
    unit_id: str | None = None
    table_id: str | None = None


def _check_assignments_structure(
    plan: Plan,
    unit_by_id: dict[str, Unit],
    table_by_id: dict[str, Table],
) -> tuple[list[Violation], dict[str, str]]:
    """Validate assignment references, duplicates, and missing units."""
    violations: list[Violation] = []
    unit_to_table: dict[str, str] = {}
    seen_counts: dict[str, int] = {}

    for unit_id, table_id in plan.assignments:
        seen_counts[unit_id] = seen_counts.get(unit_id, 0) + 1
        if unit_id not in unit_by_id:
            violations.append(
                Violation(
                    code="unknown_unit",
                    message=f"Unknown unit '{unit_id}' in plan assignments",
                    unit_id=unit_id,
                    table_id=table_id,
                )
            )
        if table_id not in table_by_id:
            violations.append(
                Violation(
                    code="unknown_table",
                    message=f"Unknown table '{table_id}' for unit '{unit_id}'",
                    unit_id=unit_id,
                    table_id=table_id,
                )
            )
        if seen_counts[unit_id] == 2:
            violations.append(
                Violation(
                    code="unit_assigned_twice",
                    message=f"Unit '{unit_id}' is assigned more than once",
                    unit_id=unit_id,
                    table_id=table_id,
                )
            )
        if unit_id not in unit_to_table:
            unit_to_table[unit_id] = table_id

    for unit_id in unit_by_id:
        if unit_id not in unit_to_table:
            violations.append(
                Violation(
                    code="unit_missing",
                    message=f"Unit '{unit_id}' is missing from plan assignments",
                    unit_id=unit_id,
                )
            )

    return violations, unit_to_table


def _check_table_constraints(
    unit_by_id: dict[str, Unit],
    table_by_id: dict[str, Table],
    unit_to_table: dict[str, str],
) -> list[Violation]:
    """Check capacity, wheelchair spots, and elderly-in-draught constraints."""
    violations: list[Violation] = []
    seats_used: dict[str, int] = {tid: 0 for tid in table_by_id}
    wc_used: dict[str, int] = {tid: 0 for tid in table_by_id}

    for unit_id, table_id in unit_to_table.items():
        unit = unit_by_id.get(unit_id)
        table = table_by_id.get(table_id)
        if unit is None or table is None:
            continue
        seats_used[table_id] += unit.size
        if "wheelchair" in unit.needs:
            wc_used[table_id] += 1
        if "elderly" in unit.needs and table.draught:
            violations.append(
                Violation(
                    code="elderly_in_draught",
                    message=f"Elderly unit '{unit_id}' assigned to draughty table '{table_id}'",
                    unit_id=unit_id,
                    table_id=table_id,
                )
            )

    for table_id, table in table_by_id.items():
        if seats_used[table_id] > table.capacity:
            violations.append(
                Violation(
                    code="capacity",
                    message=(
                        f"Table '{table_id}' over capacity: "
                        f"{seats_used[table_id]} > {table.capacity}"
                    ),
                    table_id=table_id,
                )
            )
        if wc_used[table_id] > table.wheelchair_spots:
            violations.append(
                Violation(
                    code="wheelchair_spots",
                    message=(
                        f"Table '{table_id}' wheelchair spots exceeded: "
                        f"{wc_used[table_id]} > {table.wheelchair_spots}"
                    ),
                    table_id=table_id,
                )
            )

    return violations


def _check_arrived_units(
    unit_by_id: dict[str, Unit],
    unit_to_table: dict[str, str],
    previous_plan: Plan | None,
) -> list[Violation]:
    """Ensure arrived units never move from their previous table."""
    if previous_plan is None:
        return []
    prev_map = dict(previous_plan.assignments)
    violations: list[Violation] = []
    for unit_id, unit in unit_by_id.items():
        if unit.status != "arrived":
            continue
        prev_table = prev_map.get(unit_id)
        curr_table = unit_to_table.get(unit_id)
        if prev_table is not None and curr_table is not None and curr_table != prev_table:
            violations.append(
                Violation(
                    code="arrived_unit_moved",
                    message=(
                        f"Arrived unit '{unit_id}' moved from "
                        f"'{prev_table}' to '{curr_table}'"
                    ),
                    unit_id=unit_id,
                    table_id=curr_table,
                )
            )
    return violations


def _check_hard_rule(
    rule: Rule,
    table_by_id: dict[str, Table],
    unit_to_table: dict[str, str],
) -> list[Violation]:
    """Check a single hard rule. Soft rules are never violations."""
    if not rule.hard:
        return []

    assigned = [
        (uid, unit_to_table[uid])
        for uid in rule.unit_ids
        if uid in unit_to_table and unit_to_table[uid] in table_by_id
    ]
    violations: list[Violation] = []

    if rule.type == "apart":
        by_table: dict[str, list[str]] = {}
        for uid, tid in assigned:
            by_table.setdefault(tid, []).append(uid)
        for tid, uids in by_table.items():
            if len(uids) > 1:
                violations.append(
                    Violation(
                        code="apart",
                        message=f"Rule '{rule.id}': units {uids} placed together at '{tid}'",
                        rule_id=rule.id,
                        table_id=tid,
                    )
                )

    elif rule.type == "together":
        tables_used = {tid for _, tid in assigned}
        if len(tables_used) > 1:
            violations.append(
                Violation(
                    code="together",
                    message=f"Rule '{rule.id}': units {rule.unit_ids} split across {sorted(tables_used)}",
                    rule_id=rule.id,
                )
            )

    elif rule.type == "fixed_table":
        for uid, tid in assigned:
            if tid != rule.table_id:
                violations.append(
                    Violation(
                        code="fixed_table",
                        message=(
                            f"Rule '{rule.id}': unit '{uid}' at '{tid}' "
                            f"instead of '{rule.table_id}'"
                        ),
                        rule_id=rule.id,
                        unit_id=uid,
                        table_id=tid,
                    )
                )

    elif rule.type == "avoid_draught":
        for uid, tid in assigned:
            if table_by_id[tid].draught:
                violations.append(
                    Violation(
                        code="avoid_draught",
                        message=f"Rule '{rule.id}': unit '{uid}' placed at draughty table '{tid}'",
                        rule_id=rule.id,
                        unit_id=uid,
                        table_id=tid,
                    )
                )

    elif rule.type == "near":
        max_dist = rule.max_distance_m if rule.max_distance_m is not None else 0.0
        for i in range(len(assigned)):
            u1, t1_id = assigned[i]
            t1 = table_by_id[t1_id]
            for j in range(i + 1, len(assigned)):
                u2, t2_id = assigned[j]
                t2 = table_by_id[t2_id]
                dist = math.hypot(t1.x - t2.x, t1.y - t2.y)
                if dist > max_dist:
                    violations.append(
                        Violation(
                            code="near",
                            message=(
                                f"Rule '{rule.id}': units '{u1}' ({t1_id}) and '{u2}' ({t2_id}) "
                                f"are {dist:.2f}m apart (> {max_dist:.2f}m)"
                            ),
                            rule_id=rule.id,
                        )
                    )

    return violations


def verify_plan(
    event: Event,
    plan: Plan,
    previous_plan: Plan | None = None,
) -> list[Violation]:
    """Return all hard-rule and structural violations for `plan`."""
    unit_by_id = {u.id: u for u in event.units}
    table_by_id = {t.id: t for t in event.tables}

    violations, unit_to_table = _check_assignments_structure(plan, unit_by_id, table_by_id)
    violations.extend(_check_table_constraints(unit_by_id, table_by_id, unit_to_table))
    violations.extend(_check_arrived_units(unit_by_id, unit_to_table, previous_plan))

    for rule in event.rules:
        violations.extend(_check_hard_rule(rule, table_by_id, unit_to_table))

    return violations
