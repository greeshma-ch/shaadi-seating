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


def select_rules_for_run(rule_items: list[dict[str, Any]], run_id: str | None) -> list[dict[str, Any]]:
    """Return rule data dicts visible to `run_id` (or active rules if `run_id` is None)."""
    selected: list[dict[str, Any]] = []
    for item in rule_items:
        p_state = item.get("pendingState")
        p_run = item.get("pendingRunId")
        if p_state == "add":
            if run_id is not None and p_run == run_id:
                selected.append(from_ddb(item["data"]))
        elif p_state == "delete":
            if run_id is None or p_run != run_id:
                selected.append(from_ddb(item["data"]))
        else:
            selected.append(from_ddb(item["data"]))
    return selected


def finalize_pending_rules(ddb_table: Any, pk: str, run_id: str, commit: bool) -> None:
    """Commit (`commit=True`) or roll back (`commit=False`) pending rule changes for `run_id`."""
    from boto3.dynamodb.conditions import Key

    resp = ddb_table.query(KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with("RULE#"))
    for item in resp.get("Items", []):
        if item.get("pendingRunId") != run_id:
            continue
        p_state = item.get("pendingState")
        key = {"PK": pk, "SK": item["SK"]}
        if (commit and p_state == "add") or (not commit and p_state == "delete"):
            ddb_table.update_item(
                Key=key,
                UpdateExpression="REMOVE pendingState, pendingRunId, pendingAt",
            )
        elif (commit and p_state == "delete") or (not commit and p_state == "add"):
            ddb_table.delete_item(Key=key)


def release_event_lock(ddb_table: Any, pk: str, run_id: str | None = None) -> None:
    """Release the per-event mutation lock if held (optionally matching `run_id`)."""
    from botocore.exceptions import ClientError

    try:
        if run_id is not None:
            ddb_table.delete_item(
                Key={"PK": pk, "SK": "LOCK"},
                ConditionExpression="runId = :r",
                ExpressionAttributeValues={":r": run_id},
            )
        else:
            ddb_table.delete_item(Key={"PK": pk, "SK": "LOCK"})
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
            raise
