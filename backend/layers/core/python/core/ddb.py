from __future__ import annotations

from decimal import Decimal
from typing import Any


def from_ddb(obj: Any) -> Any:
    """Recursively convert DynamoDB Decimal values to int (if whole) or float."""
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    if isinstance(obj, dict):
        return {k: from_ddb(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [from_ddb(v) for v in obj]
    if isinstance(obj, tuple):
        return [from_ddb(v) for v in obj]
    return obj


def to_ddb(obj: Any) -> Any:
    """Recursively convert Python floats to Decimal for DynamoDB writes."""
    if isinstance(obj, float):
        return Decimal(str(obj))
    if isinstance(obj, dict):
        return {k: to_ddb(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [to_ddb(v) for v in obj]
    if isinstance(obj, tuple):
        return [to_ddb(v) for v in obj]
    return obj
