from __future__ import annotations

import os
from typing import Any

from core.models import Event, Plan
from solver.model import solve


def _load_event_from_dynamodb(event_id: str, table_name: str) -> Event:
    """Load tables, units, and rules for `event_id` from the single DynamoDB table."""
    import boto3
    from boto3.dynamodb.conditions import Key

    table = boto3.resource("dynamodb").Table(table_name)
    pk = f"EVENT#{event_id}"
    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk)}
    while True:
        resp = table.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]

    tables = [item["data"] for item in items if str(item["SK"]).startswith("TABLE#")]
    units = [item["data"] for item in items if str(item["SK"]).startswith("UNIT#")]
    rules = [item["data"] for item in items if str(item["SK"]).startswith("RULE#")]
    return Event.from_dict({"id": event_id, "tables": tables, "units": units, "rules": rules})


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """AWS Lambda entry point for the OR-Tools CP-SAT solver container."""
    if "event" in payload:
        event = Event.from_dict(payload["event"])
    elif "event_id" in payload:
        table_name = os.environ["TABLE_NAME"]
        event = _load_event_from_dynamodb(str(payload["event_id"]), table_name)
    else:
        return {"status": "error", "error": "Payload must include 'event' or 'event_id'"}

    previous_plan = (
        Plan.from_dict(payload["previous_plan"])
        if payload.get("previous_plan") is not None
        else None
    )
    seed = int(payload.get("seed", 42))
    time_limit_s = float(payload.get("time_limit_s", 15.0))
    cpu_count = os.cpu_count() or 1

    result = solve(
        event,
        previous_plan=previous_plan,
        time_limit_s=time_limit_s,
        seed=seed,
        num_workers=cpu_count,
    )
    stats = dict(result.stats)
    stats["cpu_count"] = cpu_count
    stats["num_workers"] = cpu_count

    return {
        "status": result.status,
        "proven_optimal": result.proven_optimal,
        "stats": stats,
        "plan": result.plan.to_dict() if result.plan is not None else None,
        "conflicts": result.conflicts,
    }
