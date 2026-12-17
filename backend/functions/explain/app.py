from __future__ import annotations

import os
from typing import Any


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """Record terminal infeasible, timeout, or failed status on RUN#<runId>."""
    import boto3

    event_id = str(payload["eventId"])
    run_id = str(payload["runId"])
    mode = str(payload.get("mode", "infeasible"))
    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"

    if mode == "timeout":
        ddb_table.update_item(
            Key={"PK": pk, "SK": f"RUN#{run_id}"},
            UpdateExpression="SET #s = :s",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": "timeout"},
        )
        return {"eventId": event_id, "runId": run_id, "status": "timeout"}

    if mode == "failed":
        error_info = str(payload.get("error", "Task execution failed"))
        ddb_table.update_item(
            Key={"PK": pk, "SK": f"RUN#{run_id}"},
            UpdateExpression="SET #s = :s, #e = :e",
            ExpressionAttributeNames={"#s": "status", "#e": "error"},
            ExpressionAttributeValues={":s": "failed", ":e": error_info},
        )
        return {"eventId": event_id, "runId": run_id, "status": "failed", "error": error_info}

    # Default: infeasible
    run_resp = ddb_table.get_item(Key={"PK": pk, "SK": f"RUN#{run_id}"})
    conflicts = list((run_resp.get("Item") or {}).get("conflicts", []))
    ddb_table.update_item(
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
