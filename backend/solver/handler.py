from __future__ import annotations

import os
from typing import Any

from core.ddb import from_ddb, select_rules_for_run, to_ddb
from core.models import Event, Plan
from solver.model import solve


def _load_event_and_latest_plan(
    event_id: str, table_name: str, run_id: str | None = None
) -> tuple[Event, Plan | None, int]:
    """Load tables, units, rules visible to `run_id`, and latest plan version from DynamoDB."""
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

    tables = [from_ddb(item["data"]) for item in items if str(item["SK"]).startswith("TABLE#")]
    units = [from_ddb(item["data"]) for item in items if str(item["SK"]).startswith("UNIT#")]
    rule_items = [item for item in items if str(item["SK"]).startswith("RULE#")]
    rules = select_rules_for_run(rule_items, run_id)
    event = Event.from_dict({"id": event_id, "tables": tables, "units": units, "rules": rules})

    plan_items = [item for item in items if str(item["SK"]).startswith("PLAN#")]
    if not plan_items:
        return event, None, 0
    latest_item = max(plan_items, key=lambda it: int(it["version"]))
    return event, Plan.from_dict(from_ddb(latest_item["data"])), int(latest_item["version"])


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """AWS Lambda entry point for the OR-Tools CP-SAT solver container."""
    run_id = payload.get("runId")
    event_id = payload.get("eventId") or payload.get("event_id")
    base_plan_version = 0
    previous_plan: Plan | None = None

    if "event" in payload:
        event = Event.from_dict(payload["event"])
        if payload.get("previous_plan") is not None:
            previous_plan = Plan.from_dict(payload["previous_plan"])
            base_plan_version = previous_plan.version
    elif event_id is not None:
        table_name = os.environ["TABLE_NAME"]
        event, previous_plan, base_plan_version = _load_event_and_latest_plan(
            str(event_id), table_name, run_id=str(run_id) if run_id is not None else None
        )
    else:
        return {"status": "error", "error": "Payload must include 'event' or 'eventId'"}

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

    plan_dict = result.plan.to_dict() if result.plan is not None else None

    if run_id is not None and event_id is not None and "TABLE_NAME" in os.environ:
        import boto3

        ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
        ddb_table.put_item(
            Item=to_ddb(
                {
                    "PK": f"EVENT#{event_id}",
                    "SK": f"RUN#{run_id}",
                    "eventId": str(event_id),
                    "runId": str(run_id),
                    "basePlanVersion": base_plan_version,
                    "status": result.status,
                    "stage": "verifying" if result.status in ("optimal", "feasible") else result.status,
                    "provenOptimal": result.proven_optimal,
                    "stats": stats,
                    "plan": plan_dict,
                    "conflicts": result.conflicts,
                }
            )
        )
        return {
            "eventId": str(event_id),
            "runId": str(run_id),
            "status": result.status,
            "provenOptimal": result.proven_optimal,
            "basePlanVersion": base_plan_version,
        }

    return {
        "status": result.status,
        "proven_optimal": result.proven_optimal,
        "stats": stats,
        "plan": plan_dict,
        "conflicts": result.conflicts,
    }
