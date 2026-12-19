from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from typing import Any, Literal

NeedType = Literal["wheelchair", "elderly"]
UnitStatus = Literal["expected", "arrived"]
RuleType = Literal["apart", "together", "avoid_draught", "fixed_table", "near"]


@dataclass(frozen=True)
class Table:
    """A seating table in the venue floor plan."""

    id: str
    x: float
    y: float
    capacity: int
    wheelchair_spots: int
    warmth: int
    draught: bool
    side: str
    label: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Table:
        raw_label = data.get("label")
        return cls(
            id=str(data["id"]),
            x=float(data["x"]),
            y=float(data["y"]),
            capacity=int(data["capacity"]),
            wheelchair_spots=int(data["wheelchair_spots"]),
            warmth=int(data["warmth"]),
            draught=bool(data["draught"]),
            side=str(data["side"]),
            label=str(raw_label) if raw_label is not None else None,
        )


@dataclass(frozen=True)
class Unit:
    """A guest party (family or sub-family) seated together at one table.

    Note: A unit with "wheelchair" in `needs` consumes exactly one wheelchair spot
    at its assigned table.
    """

    id: str
    label: str
    size: int
    needs: list[NeedType] = field(default_factory=list)
    side: str = "shared"
    code: str = ""
    status: UnitStatus = "expected"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Unit:
        return cls(
            id=str(data["id"]),
            label=str(data["label"]),
            size=int(data["size"]),
            needs=list(data.get("needs", [])),
            side=str(data.get("side", "shared")),
            code=str(data.get("code", "")),
            status=data.get("status", "expected"),
        )


@dataclass(frozen=True)
class Rule:
    """A seating constraint or preference over one or more units."""

    id: str
    type: RuleType
    unit_ids: list[str]
    hard: bool = True
    table_id: str | None = None
    max_distance_m: float | None = None
    note: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Rule:
        table_id = data.get("table_id")
        max_dist = data.get("max_distance_m")
        note = data.get("note")
        return cls(
            id=str(data["id"]),
            type=data["type"],
            unit_ids=[str(uid) for uid in data["unit_ids"]],
            hard=bool(data["hard"]),
            table_id=str(table_id) if table_id is not None else None,
            max_distance_m=float(max_dist) if max_dist is not None else None,
            note=str(note) if note is not None else None,
        )


@dataclass(frozen=True)
class Plan:
    """A seating assignment plan.

    `assignments` is stored as a list of `(unit_id, table_id)` pairs so that
    duplicate assignments survive JSON round-trips and can be caught by the verifier.
    """

    version: int
    assignments: list[tuple[str, str]]
    moved: list[str] = field(default_factory=list)
    stats: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "assignments": [[u, t] for u, t in self.assignments],
            "moved": list(self.moved),
            "stats": dict(self.stats),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Plan:
        return cls(
            version=int(data["version"]),
            assignments=[(str(pair[0]), str(pair[1])) for pair in data["assignments"]],
            moved=[str(u) for u in data.get("moved", [])],
            stats=dict(data.get("stats", {})),
        )

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), indent=2)

    @classmethod
    def from_json(cls, raw: str) -> Plan:
        return cls.from_dict(json.loads(raw))


@dataclass(frozen=True)
class Event:
    """Complete wedding seating problem definition."""

    id: str
    tables: list[Table]
    units: list[Unit]
    rules: list[Rule]

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "tables": [t.to_dict() for t in self.tables],
            "units": [u.to_dict() for u in self.units],
            "rules": [r.to_dict() for r in self.rules],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Event:
        return cls(
            id=str(data["id"]),
            tables=[Table.from_dict(t) for t in data["tables"]],
            units=[Unit.from_dict(u) for u in data["units"]],
            rules=[Rule.from_dict(r) for r in data["rules"]],
        )

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), indent=2)

    @classmethod
    def from_json(cls, raw: str) -> Event:
        return cls.from_dict(json.loads(raw))
