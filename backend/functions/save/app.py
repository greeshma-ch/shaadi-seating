from __future__ import annotations

import os
from typing import Any

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

from core.ddb import finalize_pending_rules, from_ddb, release_event_lock, to_ddb

_DDB_TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def lambda_handler(payload: dict[str, Any], context: object) -> dict[str, Any]:
    """Save verified plan as basePlanVersion + 1 using a DynamoDB conditional write."""
    event_id = str(payload["eventId"])
    run_id = str(payload["runId"])
    pk = f"EVENT#{event_id}"

    run_resp = _DDB_TABLE.get_item(Key={"PK": pk, "SK": f"RUN#{run_id}"})
    run_item = run_resp.get("Item")
    if not run_item or not run_item.get("valid") or not run_item.get("plan"):
        raise ValueError(f"Run '{run_id}' is not verified and cannot be saved")

    base_version = int(run_item.get("basePlanVersion", 0))
    next_version = base_version + 1

    latest_resp = _DDB_TABLE.query(
        KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with("PLAN#"),
        ScanIndexForward=False,
        Limit=1,
    )
    latest_items = latest_resp.get("Items", [])
    latest_version = int(latest_items[0]["version"]) if latest_items else 0

    if latest_version != base_version:
        finalize_pending_rules(_DDB_TABLE, pk, run_id, commit=False)
        release_event_lock(_DDB_TABLE, pk, run_id=run_id)
        _DDB_TABLE.update_item(
            Key={"PK": pk, "SK": f"RUN#{run_id}"},
            UpdateExpression="SET #s = :s",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": "stale"},
        )
        return {
            "eventId": event_id,
            "runId": run_id,
            "status": "stale",
            "basePlanVersion": base_version,
            "latestVersion": latest_version,
        }

    plan_data = from_ddb(dict(run_item["plan"]))
    plan_data["version"] = next_version

    moved_details: list[dict[str, Any]] = []
    added_units: list[dict[str, Any]] = []
    guests_moved = 0
    if base_version > 0:
        base_resp = _DDB_TABLE.get_item(Key={"PK": pk, "SK": f"PLAN#{base_version:06d}"})
        base_data = from_ddb((base_resp.get("Item") or {}).get("data", {}))
        prev_map = {str(u): str(t) for u, t in base_data.get("assignments", [])}
        curr_map = {str(u): str(t) for u, t in plan_data.get("assignments", [])}

        units_resp = _DDB_TABLE.query(
            KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with("UNIT#"),
        )
        unit_info = {
            str(from_ddb(it["data"])["id"]): from_ddb(it["data"])
            for it in units_resp.get("Items", [])
        }

        for uid, to_table in curr_map.items():
            info = unit_info.get(uid, {})
            label = str(info.get("label", uid))
            size = int(info.get("size", 0))
            if uid not in prev_map:
                added_units.append({"unitId": uid, "label": label, "size": size, "toTable": to_table})
            elif prev_map[uid] != to_table:
                moved_details.append(
                    {
                        "unitId": uid,
                        "label": label,
                        "size": size,
                        "fromTable": prev_map[uid],
                        "toTable": to_table,
                    }
                )
                guests_moved += size

        plan_data["moved"] = [m["unitId"] for m in moved_details]
        stats = dict(plan_data.get("stats", {}))
        stats["guests_moved"] = guests_moved
        stats["units_moved"] = len(moved_details)
        plan_data["stats"] = stats

    try:
        _DDB_TABLE.put_item(
            Item=to_ddb(
                {
                    "PK": pk,
                    "SK": f"PLAN#{next_version:06d}",
                    "version": next_version,
                    "runId": run_id,
                    "data": plan_data,
                }
            ),
            ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            finalize_pending_rules(_DDB_TABLE, pk, run_id, commit=False)
            release_event_lock(_DDB_TABLE, pk, run_id=run_id)
            _DDB_TABLE.update_item(
                Key={"PK": pk, "SK": f"RUN#{run_id}"},
                UpdateExpression="SET #s = :s",
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={":s": "stale"},
            )
            return {
                "eventId": event_id,
                "runId": run_id,
                "status": "stale",
                "basePlanVersion": base_version,
            }
        raise

    finalize_pending_rules(_DDB_TABLE, pk, run_id, commit=True)
    release_event_lock(_DDB_TABLE, pk, run_id=run_id)

    _DDB_TABLE.update_item(
        Key={"PK": pk, "SK": f"RUN#{run_id}"},
        UpdateExpression="SET #s = :s, stage = :st, savedVersion = :sv, movedDetails = :md, addedUnits = :au, guestsMoved = :gm",
        ExpressionAttributeNames={"#s": "status"},
        ExpressionAttributeValues=to_ddb(
            {
                ":s": "saved",
                ":st": "saved",
                ":sv": next_version,
                ":md": moved_details,
                ":au": added_units,
                ":gm": guests_moved,
            }
        ),
    )
    return {
        "eventId": event_id,
        "runId": run_id,
        "status": "saved",
        "version": next_version,
        "movedDetails": moved_details,
        "addedUnits": added_units,
        "guestsMoved": guests_moved,
    }
