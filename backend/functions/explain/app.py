from __future__ import annotations

import os
from typing import Any

import boto3

from core.ddb import finalize_pending_rules, release_event_lock

_DDB_TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """Record terminal infeasible, timeout, or failed status on RUN#<runId>, rolling back pending rules."""
    event_id = str(payload["eventId"])
    run_id = str(payload["runId"])
    mode = str(payload.get("mode", "infeasible"))
    pk = f"EVENT#{event_id}"

    finalize_pending_rules(_DDB_TABLE, pk, run_id, commit=False)
    release_event_lock(_DDB_TABLE, pk, run_id=run_id)

    if mode == "timeout":
        _DDB_TABLE.update_item(
            Key={"PK": pk, "SK": f"RUN#{run_id}"},
            UpdateExpression="SET #s = :s",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": "timeout"},
        )
        return {"eventId": event_id, "runId": run_id, "status": "timeout"}

    if mode == "failed":
        error_info = str(payload.get("error", "Task execution failed"))
        _DDB_TABLE.update_item(
            Key={"PK": pk, "SK": f"RUN#{run_id}"},
            UpdateExpression="SET #s = :s, #e = :e",
            ExpressionAttributeNames={"#s": "status", "#e": "error"},
            ExpressionAttributeValues={":s": "failed", ":e": error_info},
        )
        return {"eventId": event_id, "runId": run_id, "status": "failed", "error": error_info}

    run_resp = _DDB_TABLE.get_item(Key={"PK": pk, "SK": f"RUN#{run_id}"})
    conflicts = list((run_resp.get("Item") or {}).get("conflicts", []))
    _DDB_TABLE.update_item(
        Key={"PK": pk, "SK": f"RUN#{run_id}"},
        UpdateExpression="SET #s = :s",
        ExpressionAttributeNames={"#s": "status"},
        ExpressionAttributeValues={":s": "infeasible"},
    )
    return {
        "eventId": event_id,
        "runId": run_id,
        "status": "infeasible",
        "conflicts": conflicts,
    }
