from __future__ import annotations

import json
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent
for _p in (str(_REPO_ROOT), str(_REPO_ROOT / "backend")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from data.generate import generate_aisle_event  # noqa: E402


def export_sample(output_path: Path) -> None:
    """Export generate_aisle_event(42) without guest codes for the signed-out frontend."""
    event, plan = generate_aisle_event(42)
    sanitized_units = [
        {k: v for k, v in u.to_dict().items() if k != "code"}
        for u in event.units
    ]
    payload = {
        "eventId": event.id,
        "tables": [t.to_dict() for t in event.tables],
        "units": sanitized_units,
        "rules": [r.to_dict() for r in event.rules],
        "plan": plan.to_dict(),
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    out = _REPO_ROOT / "web" / "src" / "data" / "sampleEvent.json"
    export_sample(out)
    print(f"Wrote {out}")
