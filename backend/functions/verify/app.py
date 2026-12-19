from __future__ import annotations

import os
from typing import Any

import boto3
from boto3.dynamodb.conditions import Key

from core.ddb import from_ddb, select_rules_for_run
from core.models import Event, Plan
from core.verifier import verify_plan

_DDB_TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """Verify candidate plan in RUN#<runId> against EVENT#<id> and basePlanVersion."""
    event_id = str(payload["eventId"])
    run_id = str(payload["runId"])
    status = str(payload.get("status", "feasible"))
    pk = f"EVENT#{event_id}"

    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk)}
    while True:
        resp = _DDB_TABLE.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]

    tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
    units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
    rule_items = [i for i in items if str(i["SK"]).startswith("RULE#")]
    rules = select_rules_for_run(rule_items, run_id)
    event = Event.from_dict({"id": event_id, "tables": tables, "units": units, "rules": rules})

    run_resp = _DDB_TABLE.get_item(Key={"PK": pk, "SK": f"RUN#{run_id}"})
    run_item = run_resp.get("Item")
    if not run_item or not run_item.get("plan"):
        raise ValueError(f"Missing candidate plan for run '{run_id}'")

    candidate_plan = Plan.from_dict(from_ddb(run_item["plan"]))
    base_version = int(run_item.get("basePlanVersion", 0))
    previous_plan: Plan | None = None
    if base_version > 0:
        prev_resp = _DDB_TABLE.get_item(Key={"PK": pk, "SK": f"PLAN#{base_version:06d}"})
        if "Item" not in prev_resp:
            raise ValueError(f"Missing base plan version {base_version} for event '{event_id}'")
        previous_plan = Plan.from_dict(from_ddb(prev_resp["Item"]["data"]))

    violations = verify_plan(event, candidate_plan, previous_plan=previous_plan)
    violation_dicts = [{"code": v.code, "message": v.message} for v in violations]
    valid = len(violations) == 0

    _DDB_TABLE.update_item(
        Key={"PK": pk, "SK": f"RUN#{run_id}"},
        UpdateExpression="SET #v = :v, violations = :viol, stage = :st",
        ExpressionAttributeNames={"#v": "valid"},
        ExpressionAttributeValues={":v": valid, ":viol": violation_dicts, ":st": "saving" if valid else "failed"},
    )

    return {
        "eventId": event_id,
        "runId": run_id,
        "status": status,
        "valid": valid,
        "violationCount": len(violations),
    }
