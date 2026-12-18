from __future__ import annotations

import os
from typing import Any

import boto3
from boto3.dynamodb.conditions import Key

_DDB_TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """Validate that the event exists and has both tables and units."""
    event_id = str(payload["eventId"])
    run_id = str(payload["runId"])
    pk = f"EVENT#{event_id}"

    tables_resp = _DDB_TABLE.query(
        KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with("TABLE#"),
        Select="COUNT",
    )
    units_resp = _DDB_TABLE.query(
        KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with("UNIT#"),
        Select="COUNT",
    )
    if tables_resp.get("Count", 0) == 0 or units_resp.get("Count", 0) == 0:
        raise ValueError(f"Event '{event_id}' is missing tables or units")

    _DDB_TABLE.put_item(
        Item={"PK": pk, "SK": f"RUN#{run_id}", "eventId": event_id, "runId": run_id, "status": "running", "stage": "solving"}
    )

    return {
        "eventId": event_id,
        "runId": run_id,
        "seed": int(payload.get("seed", 42)),
    }
