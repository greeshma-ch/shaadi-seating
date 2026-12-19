from __future__ import annotations

import os
from typing import Any

import boto3
from boto3.dynamodb.conditions import Key

from core.ddb import from_ddb, select_rules_for_run

_DDB_TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """Validate that the event has tables, units, and no orphan rules."""
    event_id = str(payload["eventId"])
    run_id = str(payload["runId"])
    pk = f"EVENT#{event_id}"

    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk)}
    while True:
        resp = _DDB_TABLE.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]

    table_count = sum(1 for i in items if str(i["SK"]).startswith("TABLE#"))
    unit_ids = {
        str(from_ddb(i["data"])["id"])
        for i in items
        if str(i["SK"]).startswith("UNIT#")
    }
    if table_count == 0 or not unit_ids:
        raise ValueError(f"Event '{event_id}' is missing tables or units")

    rule_items = [i for i in items if str(i["SK"]).startswith("RULE#")]
    for rule in select_rules_for_run(rule_items, run_id):
        missing = [uid for uid in rule.get("unit_ids", []) if str(uid) not in unit_ids]
        if missing:
            raise ValueError(
                f"Orphan rule '{rule.get('id')}' references missing unit(s): {', '.join(map(str, missing))}"
            )

    _DDB_TABLE.put_item(
        Item={"PK": pk, "SK": f"RUN#{run_id}", "eventId": event_id, "runId": run_id, "status": "running", "stage": "solving"}
    )

    return {
        "eventId": event_id,
        "runId": run_id,
        "seed": int(payload.get("seed", 42)),
    }
