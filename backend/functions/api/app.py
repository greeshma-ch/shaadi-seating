from __future__ import annotations

import hmac
import json
import os
import re
import secrets
import time
import uuid
from typing import Any

from core.ddb import (
    finalize_pending_rules,
    from_ddb,
    release_event_lock,
    select_rules_for_run,
    to_ddb,
)

_CACHED_PASSCODE: str | None = None
_ALLOWED_NEEDS = {"wheelchair", "elderly"}
_ALLOWED_SIDES = {"bride": "bride", "groom": "groom", "either": "shared"}
_ALLOWED_RULE_TYPES = {"apart", "together", "near"}
_MAX_RULES_PER_EVENT = 100
_LOCK_TTL_S = 90
_PENDING_MAX_AGE_S = 300
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_CODE_LEN = 8
_CODE_RE = re.compile(rf"^[{_CODE_ALPHABET}]{{{_CODE_LEN}}}$")


def _generate_guest_code() -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(_CODE_LEN))


def _json_response(
    status_code: int,
    body: dict[str, Any],
    extra_headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    headers = {"Content-Type": "application/json"}
    if extra_headers:
        headers.update(extra_headers)
    return {
        "statusCode": status_code,
        "headers": headers,
        "body": json.dumps(from_ddb(body)),
    }


def _get_expected_passcode() -> str | None:
    """Fetch planner passcode from SSM Parameter Store (SecureString) at runtime."""
    global _CACHED_PASSCODE
    if _CACHED_PASSCODE is not None:
        return _CACHED_PASSCODE

    param_name = os.environ.get("PASSCODE_PARAM_NAME")
    if not param_name:
        return None

    import boto3

    ssm = boto3.client("ssm")
    resp = ssm.get_parameter(Name=param_name, WithDecryption=True)
    _CACHED_PASSCODE = str(resp["Parameter"]["Value"])
    return _CACHED_PASSCODE


def _is_authorized(headers: dict[str, str]) -> bool:
    """Verify X-Planner-Passcode header in constant time."""
    lower_headers = {k.lower(): v for k, v in (headers or {}).items()}
    provided = lower_headers.get("x-planner-passcode")
    if not provided:
        return False
    expected = _get_expected_passcode()
    if not expected:
        return False
    return hmac.compare_digest(provided, expected)


def _handle_upload_guests(event_id: str, raw_body: str) -> dict[str, Any]:
    import boto3

    if not raw_body:
        return _json_response(400, {"error": "Request body is required"})

    payload = to_ddb(json.loads(raw_body))
    tables = payload.get("tables", [])
    units = payload.get("units", [])
    rules = payload.get("rules", [])

    bucket_name = os.environ["BUCKET_NAME"]
    table_name = os.environ["TABLE_NAME"]

    s3 = boto3.client("s3")
    s3.put_object(
        Bucket=bucket_name,
        Key=f"events/{event_id}/guests.json",
        Body=raw_body.encode("utf-8"),
        ContentType="application/json",
    )

    ddb_table = boto3.resource("dynamodb").Table(table_name)
    pk = f"EVENT#{event_id}"
    with ddb_table.batch_writer() as batch:
        for t in tables:
            batch.put_item(Item={"PK": pk, "SK": f"TABLE#{t['id']}", "data": t})
        for u in units:
            # Always ignore any incoming seeded/client code and generate a random 8-char code server-side.
            u_clean = dict(u)
            u_clean["code"] = _generate_guest_code()
            batch.put_item(Item={"PK": pk, "SK": f"UNIT#{u_clean['id']}", "data": u_clean})
        for r in rules:
            batch.put_item(Item={"PK": pk, "SK": f"RULE#{r['id']}", "data": r})

    return _json_response(
        200,
        {
            "eventId": event_id,
            "tables": len(tables),
            "units": len(units),
            "rules": len(rules),
        },
    )


def _handle_get_plan(event_id: str) -> dict[str, Any]:
    import boto3
    from boto3.dynamodb.conditions import Key

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    resp = ddb_table.query(
        KeyConditionExpression=Key("PK").eq(f"EVENT#{event_id}") & Key("SK").begins_with("PLAN#"),
        ScanIndexForward=False,
        Limit=1,
    )
    items = resp.get("Items", [])
    if not items:
        return _json_response(404, {"error": "No plan found"})
    return _json_response(200, {"eventId": event_id, "plan": items[0].get("data", items[0])})


def _build_execution_arn(state_machine_arn: str, run_id: str) -> str:
    """Build Step Functions execution ARN server-side from state machine ARN and runId."""
    if ":stateMachine:" not in state_machine_arn:
        raise ValueError("Invalid STATE_MACHINE_ARN")
    return state_machine_arn.replace(":stateMachine:", ":execution:", 1) + f":{run_id}"


def _acquire_event_lock(ddb_table: Any, pk: str, run_id: str) -> bool:
    """Acquire per-event mutation lock with conditional write and short expiry."""
    from botocore.exceptions import ClientError

    now = int(time.time())
    try:
        ddb_table.put_item(
            Item={
                "PK": pk,
                "SK": "LOCK",
                "runId": run_id,
                "expiresAt": now + _LOCK_TTL_S,
            },
            ConditionExpression="attribute_not_exists(PK) OR expiresAt < :now",
            ExpressionAttributeValues={":now": now},
        )
        return True
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return False
        raise


def _cleanup_stale_pending_rules(ddb_table: Any, pk: str) -> None:
    """Remove or restore pending rules left by dead runs older than 5 minutes."""
    from boto3.dynamodb.conditions import Key

    cutoff = int(time.time()) - _PENDING_MAX_AGE_S
    resp = ddb_table.query(KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with("RULE#"))
    for item in resp.get("Items", []):
        p_state = item.get("pendingState")
        p_at = item.get("pendingAt")
        if not p_state or p_at is None or int(p_at) >= cutoff:
            continue
        key = {"PK": pk, "SK": item["SK"]}
        if p_state == "add":
            ddb_table.delete_item(Key=key)
        elif p_state == "delete":
            ddb_table.update_item(
                Key=key,
                UpdateExpression="REMOVE pendingState, pendingRunId, pendingAt",
            )


def _query_event_items(ddb_table: Any, pk: str) -> list[dict[str, Any]]:
    from boto3.dynamodb.conditions import Key

    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk)}
    while True:
        resp = ddb_table.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
    return items


def _validate_new_rule(
    body: dict[str, Any],
    tables: list[dict[str, Any]],
    units: list[dict[str, Any]],
    active_rules: list[dict[str, Any]],
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Validate rule payload against existing units, tables, and active rules."""
    rule_type = body.get("type")
    if rule_type not in _ALLOWED_RULE_TYPES:
        return None, _json_response(400, {"error": "Rule type must be apart, together, or near"})

    raw_units = body.get("unit_ids")
    if not isinstance(raw_units, list) or len(raw_units) != 2:
        return None, _json_response(400, {"error": "Exactly two family units must be selected"})
    uid_a, uid_b = str(raw_units[0]), str(raw_units[1])
    if not uid_a or not uid_b or uid_a == uid_b:
        return None, _json_response(400, {"error": "Choose two different families"})

    unit_map = {str(u["id"]): u for u in units}
    if uid_a not in unit_map or uid_b not in unit_map:
        return None, _json_response(400, {"error": "Selected family was not found in this event"})

    hard = body.get("hard")
    if not isinstance(hard, bool):
        return None, _json_response(400, {"error": "hard must be a boolean"})

    max_distance_m: float | None = None
    if rule_type == "near":
        raw_dist = body.get("max_distance_m")
        if isinstance(raw_dist, bool) or not isinstance(raw_dist, (int, float)) or raw_dist <= 0 or raw_dist > 100:
            return None, _json_response(400, {"error": "max_distance_m must be between 0 and 100"})
        max_distance_m = float(raw_dist)

    raw_note = body.get("note")
    note: str | None = None
    if raw_note is not None:
        cleaned = str(raw_note).strip()
        if len(cleaned) > 80:
            return None, _json_response(400, {"error": "Note must be 80 characters or fewer"})
        if cleaned:
            note = cleaned

    if len(active_rules) >= _MAX_RULES_PER_EVENT:
        return None, _json_response(400, {"error": f"Maximum of {_MAX_RULES_PER_EVENT} rules per event reached"})

    pair = tuple(sorted([uid_a, uid_b]))
    for existing in active_rules:
        ex_pair = tuple(sorted(str(u) for u in existing.get("unit_ids", [])))
        if ex_pair != pair:
            continue
        ex_type = existing.get("type")
        if ex_type == rule_type:
            return None, _json_response(409, {"error": f"This pair already has a {rule_type} rule"})
        if {ex_type, rule_type} == {"apart", "together"}:
            return None, _json_response(
                400, {"error": "These families already have a conflicting rule (apart vs together)"}
            )

    if rule_type == "together" and hard:
        combined_size = int(unit_map[uid_a]["size"]) + int(unit_map[uid_b]["size"])
        max_cap = max((int(t["capacity"]) for t in tables), default=0)
        if combined_size > max_cap:
            return None, _json_response(
                400,
                {
                    "error": (
                        f"Combined family size ({combined_size}) exceeds the largest table capacity ({max_cap})"
                    )
                },
            )

    rule_id = f"R_PLANNER_{uuid.uuid4().hex[:10].upper()}"
    rule_data: dict[str, Any] = {
        "id": rule_id,
        "type": rule_type,
        "unit_ids": [uid_a, uid_b],
        "hard": hard,
        "table_id": None,
        "max_distance_m": max_distance_m,
        "note": note,
    }
    return rule_data, None


def _handle_start_solve(event_id: str, raw_body: str) -> dict[str, Any]:
    import boto3

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    run_id = str(uuid.uuid4())
    if not _acquire_event_lock(ddb_table, pk, run_id):
        return _json_response(409, {"error": "Another change is running"})

    _cleanup_stale_pending_rules(ddb_table, pk)
    body = json.loads(raw_body) if raw_body else {}
    seed = int(body.get("seed", 42))
    apart_rules = body.get("apartRules") or []
    pending_rule_ids: list[str] = []

    try:
        if apart_rules:
            if not isinstance(apart_rules, list):
                release_event_lock(ddb_table, pk, run_id=run_id)
                return _json_response(400, {"error": "apartRules must be a list"})
            items = _query_event_items(ddb_table, pk)
            tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
            units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
            active_rules = select_rules_for_run(
                [i for i in items if str(i["SK"]).startswith("RULE#")], None
            )
            now = int(time.time())
            for spec in apart_rules:
                rule_data, err = _validate_new_rule(
                    {
                        "type": "apart",
                        "unit_ids": [spec.get("unitIdA"), spec.get("unitIdB")],
                        "hard": bool(spec.get("hard", True)),
                    },
                    tables,
                    units,
                    active_rules,
                )
                if err is not None or rule_data is None:
                    finalize_pending_rules(ddb_table, pk, run_id, commit=False)
                    release_event_lock(ddb_table, pk, run_id=run_id)
                    return err or _json_response(400, {"error": "Invalid apart rule"})
                ddb_table.put_item(
                    Item=to_ddb(
                        {
                            "PK": pk,
                            "SK": f"RULE#{rule_data['id']}",
                            "data": rule_data,
                            "pendingState": "add",
                            "pendingRunId": run_id,
                            "pendingAt": now,
                        }
                    ),
                    ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
                )
                active_rules.append(rule_data)
                pending_rule_ids.append(rule_data["id"])

        state_machine_arn = os.environ["STATE_MACHINE_ARN"]
        sfn = boto3.client("stepfunctions")
        sfn.start_execution(
            stateMachineArn=state_machine_arn,
            name=run_id,
            input=json.dumps(
                {
                    "eventId": event_id,
                    "runId": run_id,
                    "seed": seed,
                    "pendingRuleIds": pending_rule_ids,
                }
            ),
        )
    except Exception:
        finalize_pending_rules(ddb_table, pk, run_id, commit=False)
        release_event_lock(ddb_table, pk, run_id=run_id)
        raise

    return _json_response(
        202,
        {
            "eventId": event_id,
            "runId": run_id,
            "executionId": run_id,
            "pendingRuleIds": pending_rule_ids,
        },
    )


def _handle_add_rule(event_id: str, raw_body: str) -> dict[str, Any]:
    import boto3

    if not raw_body:
        return _json_response(400, {"error": "Request body is required"})
    body = json.loads(raw_body)
    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    run_id = str(uuid.uuid4())
    if not _acquire_event_lock(ddb_table, pk, run_id):
        return _json_response(409, {"error": "Another change is running"})

    try:
        _cleanup_stale_pending_rules(ddb_table, pk)
        items = _query_event_items(ddb_table, pk)
        tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
        units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
        active_rules = select_rules_for_run(
            [i for i in items if str(i["SK"]).startswith("RULE#")], None
        )
        rule_data, err = _validate_new_rule(body, tables, units, active_rules)
        if err is not None or rule_data is None:
            release_event_lock(ddb_table, pk, run_id=run_id)
            return err or _json_response(400, {"error": "Invalid rule"})

        now = int(time.time())
        ddb_table.put_item(
            Item=to_ddb(
                {
                    "PK": pk,
                    "SK": f"RULE#{rule_data['id']}",
                    "data": rule_data,
                    "pendingState": "add",
                    "pendingRunId": run_id,
                    "pendingAt": now,
                }
            ),
            ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
        )

        sfn = boto3.client("stepfunctions")
        sfn.start_execution(
            stateMachineArn=os.environ["STATE_MACHINE_ARN"],
            name=run_id,
            input=json.dumps(
                {
                    "eventId": event_id,
                    "runId": run_id,
                    "seed": int(body.get("seed", 42)),
                    "pendingRuleIds": [rule_data["id"]],
                }
            ),
        )
    except Exception:
        finalize_pending_rules(ddb_table, pk, run_id, commit=False)
        release_event_lock(ddb_table, pk, run_id=run_id)
        raise

    return _json_response(
        202,
        {"eventId": event_id, "runId": run_id, "executionId": run_id, "rule": rule_data},
    )


def _handle_delete_rule(event_id: str, rule_id: str) -> dict[str, Any]:
    import boto3
    from botocore.exceptions import ClientError

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    run_id = str(uuid.uuid4())
    if not _acquire_event_lock(ddb_table, pk, run_id):
        return _json_response(409, {"error": "Another change is running"})

    try:
        _cleanup_stale_pending_rules(ddb_table, pk)
        now = int(time.time())
        try:
            ddb_table.update_item(
                Key={"PK": pk, "SK": f"RULE#{rule_id}"},
                UpdateExpression="SET pendingState = :ps, pendingRunId = :pr, pendingAt = :pa",
                ConditionExpression="attribute_exists(PK) AND attribute_exists(SK) AND attribute_not_exists(pendingState)",
                ExpressionAttributeValues={":ps": "delete", ":pr": run_id, ":pa": now},
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                release_event_lock(ddb_table, pk, run_id=run_id)
                return _json_response(404, {"error": "Rule not found"})
            raise

        sfn = boto3.client("stepfunctions")
        sfn.start_execution(
            stateMachineArn=os.environ["STATE_MACHINE_ARN"],
            name=run_id,
            input=json.dumps(
                {
                    "eventId": event_id,
                    "runId": run_id,
                    "seed": 42,
                    "pendingRuleIds": [rule_id],
                }
            ),
        )
    except Exception:
        finalize_pending_rules(ddb_table, pk, run_id, commit=False)
        release_event_lock(ddb_table, pk, run_id=run_id)
        raise

    return _json_response(
        202,
        {"eventId": event_id, "runId": run_id, "executionId": run_id, "deletingRuleId": rule_id},
    )


def _handle_get_solve_status(event_id: str, run_id: str) -> dict[str, Any]:
    import boto3
    from botocore.exceptions import ClientError

    state_machine_arn = os.environ["STATE_MACHINE_ARN"]
    exec_arn = _build_execution_arn(state_machine_arn, run_id)

    sfn = boto3.client("stepfunctions")
    try:
        desc = sfn.describe_execution(executionArn=exec_arn)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ExecutionDoesNotExist":
            return _json_response(404, {"error": "Run not found"})
        raise

    exec_input = json.loads(desc.get("input") or "{}")
    if exec_input.get("eventId") != event_id:
        return _json_response(404, {"error": "Run not found for this event"})

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    run_resp = ddb_table.get_item(Key={"PK": f"EVENT#{event_id}", "SK": f"RUN#{run_id}"})
    run_item = run_resp.get("Item") or {}

    result: dict[str, Any] = {
        "eventId": event_id,
        "runId": run_id,
        "executionStatus": desc["status"],
        "runStatus": run_item.get("status"),
        "stage": run_item.get("stage"),
        "savedVersion": run_item.get("savedVersion"),
        "conflicts": run_item.get("conflicts", []),
        "stats": run_item.get("stats", {}),
        "movedDetails": run_item.get("movedDetails", []),
        "addedUnits": run_item.get("addedUnits", []),
        "guestsMoved": run_item.get("guestsMoved", 0),
    }
    if desc.get("startDate") is not None:
        result["startDate"] = desc["startDate"].isoformat()
    if desc.get("stopDate") is not None:
        result["stopDate"] = desc["stopDate"].isoformat()
    if desc.get("output"):
        result["output"] = json.loads(desc["output"])
    return _json_response(200, result)


def _handle_get_overview(event_id: str) -> dict[str, Any]:
    """Return event tables, units (without guest codes), rules, and latest plan."""
    import boto3
    from boto3.dynamodb.conditions import Key

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk)}
    while True:
        resp = ddb_table.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]

    tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
    units = [
        {k: v for k, v in from_ddb(i["data"]).items() if k != "code"}
        for i in items
        if str(i["SK"]).startswith("UNIT#")
    ]
    rules = select_rules_for_run(
        [i for i in items if str(i["SK"]).startswith("RULE#")],
        None,
    )

    if not tables and not units:
        return _json_response(404, {"error": f"Event '{event_id}' not found"})

    plan_items = [i for i in items if str(i["SK"]).startswith("PLAN#")]
    latest_plan = None
    if plan_items:
        latest = max(plan_items, key=lambda it: int(it["version"]))
        latest_plan = from_ddb(latest.get("data", latest))

    return _json_response(
        200,
        {
            "eventId": event_id,
            "tables": tables,
            "units": units,
            "rules": rules,
            "plan": latest_plan,
        },
    )


def _strip_code(unit: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in unit.items() if k != "code"}


def _handle_add_unit(event_id: str, raw_body: str) -> dict[str, Any]:
    import boto3
    from botocore.exceptions import ClientError

    if not raw_body:
        return _json_response(400, {"error": "Request body is required"})

    body = json.loads(raw_body)
    label = str(body.get("label", "")).strip()
    if not label or len(label) > 40:
        return _json_response(400, {"error": "Label must be 1 to 40 characters"})

    raw_size = body.get("size")
    if isinstance(raw_size, bool) or not isinstance(raw_size, int) or raw_size < 1 or raw_size > 10:
        return _json_response(400, {"error": "Size must be an integer between 1 and 10"})

    raw_needs = body.get("needs", [])
    if not isinstance(raw_needs, list) or any(n not in _ALLOWED_NEEDS for n in raw_needs):
        return _json_response(400, {"error": "Needs may only contain 'wheelchair' or 'elderly'"})
    needs = sorted(set(raw_needs))

    raw_side = str(body.get("side", "")).strip().lower()
    if raw_side not in _ALLOWED_SIDES:
        return _json_response(400, {"error": "Side must be 'bride', 'groom', or 'either'"})
    unit_side = _ALLOWED_SIDES[raw_side]

    req_id = re.sub(r"[^A-Za-z0-9_-]", "", str(body.get("requestId", "")))[:24]
    if not req_id:
        req_id = uuid.uuid4().hex[:12]
    unit_id = f"U_LATE_{req_id}"
    code = _generate_guest_code()

    unit_data = {
        "id": unit_id,
        "label": label,
        "size": raw_size,
        "needs": needs,
        "side": unit_side,
        "code": code,
        "status": "expected",
    }

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    lock_id = f"unit-{uuid.uuid4().hex[:12]}"
    if not _acquire_event_lock(ddb_table, pk, lock_id):
        return _json_response(409, {"error": "Another change is running"})

    sk = f"UNIT#{unit_id}"
    try:
        items = _query_event_items(ddb_table, pk)
        existing_units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
        existing_same_sk = next((i for i in items if i["SK"] == sk), None)
        if existing_same_sk is None and any(
            str(u.get("label", "")).strip().lower() == label.lower() for u in existing_units
        ):
            return _json_response(409, {"error": f"A family named '{label}' already exists"})

        try:
            ddb_table.put_item(
                Item=to_ddb({"PK": pk, "SK": sk, "data": unit_data}),
                ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                existing = ddb_table.get_item(Key={"PK": pk, "SK": sk}).get("Item", {})
                return _json_response(
                    200,
                    {"eventId": event_id, "unit": _strip_code(from_ddb(existing.get("data", unit_data)))},
                )
            raise
    finally:
        release_event_lock(ddb_table, pk, run_id=lock_id)

    return _json_response(201, {"eventId": event_id, "unit": _strip_code(unit_data)})


def _handle_delete_unit(event_id: str, unit_id: str) -> dict[str, Any]:
    import boto3
    from botocore.exceptions import ClientError
    from core.models import Event, Plan
    from core.verifier import verify_plan

    if not unit_id.startswith(("U_LATE_", "U_FILL_")):
        return _json_response(400, {"error": "Only U_LATE_ or U_FILL_ units may be deleted"})

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    lock_id = f"delunit-{uuid.uuid4().hex[:12]}"
    if not _acquire_event_lock(ddb_table, pk, lock_id):
        return _json_response(409, {"error": "Another change is running"})

    sk = f"UNIT#{unit_id}"
    try:
        try:
            ddb_table.delete_item(
                Key={"PK": pk, "SK": sk},
                ConditionExpression="attribute_exists(PK) AND attribute_exists(SK)",
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return _json_response(404, {"error": "Unit not found"})
            raise

        items = _query_event_items(ddb_table, pk)
        tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
        remaining_units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
        all_rules = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("RULE#")]
        deleted_rule_ids = {
            r["id"] for r in all_rules if unit_id in [str(u) for u in r.get("unit_ids", [])]
        }
        for rid in deleted_rule_ids:
            ddb_table.delete_item(Key={"PK": pk, "SK": f"RULE#{rid}"})

        remaining_rules = [r for r in all_rules if r["id"] not in deleted_rule_ids]
        plan_items = [i for i in items if str(i["SK"]).startswith("PLAN#")]
        new_version = None
        if plan_items:
            latest_item = max(plan_items, key=lambda it: int(it["version"]))
            latest_data = from_ddb(latest_item.get("data", {}))
            if latest_data.get("assignments") and any(
                str(pair[0]) == unit_id for pair in latest_data["assignments"]
            ):
                prev_plan = Plan.from_dict(latest_data)
                next_version = int(latest_item["version"]) + 1
                filtered_assignments = [(u, t) for u, t in prev_plan.assignments if u != unit_id]
                new_plan = Plan(
                    version=next_version,
                    assignments=filtered_assignments,
                    moved=[],
                    stats=dict(prev_plan.stats),
                )
                event_obj = Event.from_dict(
                    {"id": event_id, "tables": tables, "units": remaining_units, "rules": remaining_rules}
                )
                violations = verify_plan(event_obj, new_plan, previous_plan=prev_plan)
                if violations:
                    return _json_response(
                        400, {"error": f"Unit removal failed verification: {violations[0].message}"}
                    )
                ddb_table.put_item(
                    Item=to_ddb(
                        {
                            "PK": pk,
                            "SK": f"PLAN#{next_version:06d}",
                            "version": next_version,
                            "data": new_plan.to_dict(),
                        }
                    ),
                    ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
                )
                new_version = next_version
    finally:
        release_event_lock(ddb_table, pk, run_id=lock_id)

    return _json_response(
        200,
        {
            "eventId": event_id,
            "deleted": unit_id,
            "deletedRules": sorted(deleted_rule_ids),
            "version": new_version,
        },
    )


def _handle_demo_fill(event_id: str) -> dict[str, Any]:
    import boto3

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    lock_id = f"demofill-{uuid.uuid4().hex[:12]}"
    if not _acquire_event_lock(ddb_table, pk, lock_id):
        return _json_response(409, {"error": "Another change is running"})
    try:
        return _handle_demo_fill_inner(event_id, ddb_table, pk)
    finally:
        release_event_lock(ddb_table, pk, run_id=lock_id)


def _handle_demo_fill_inner(event_id: str, ddb_table: Any, pk: str) -> dict[str, Any]:
    """Add pinned U_FILL_ units + R_FILL_ fixed_table rules so a late family of 6 forces >=2 real moves."""
    from boto3.dynamodb.conditions import Key
    from core.models import Event, Plan
    from core.verifier import verify_plan

    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk)}
    while True:
        resp = ddb_table.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]

    tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
    units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
    rules = select_rules_for_run(
        [i for i in items if str(i["SK"]).startswith("RULE#")],
        None,
    )
    if not tables:
        return _json_response(404, {"error": f"Event '{event_id}' not found"})

    plan_items = [i for i in items if str(i["SK"]).startswith("PLAN#")]
    if not plan_items:
        return _json_response(400, {"error": "Solve an initial plan before adding demo filler"})

    latest_item = max(plan_items, key=lambda it: int(it["version"]))
    base_version = int(latest_item["version"])
    prev_plan = Plan.from_dict(from_ddb(latest_item["data"]))

    unit_by_id = {u["id"]: u for u in units}
    used = {t["id"]: 0 for t in tables}
    movable_at: dict[str, list[dict[str, Any]]] = {t["id"]: [] for t in tables}
    fixed_unit_ids = {
        uid
        for r in rules
        if r.get("hard") and r.get("type") == "fixed_table"
        for uid in r.get("unit_ids", [])
    }

    for uid, tid in prev_plan.assignments:
        if tid in used and uid in unit_by_id:
            u = unit_by_id[uid]
            used[tid] += int(u["size"])
            if u.get("status") != "arrived" and uid not in fixed_unit_ids and not uid.startswith("U_FILL_"):
                movable_at[tid].append(u)

    total_cap = sum(int(t["capacity"]) for t in tables)
    total_used = sum(used.values())
    if total_cap - total_used < 6:
        return _json_response(400, {"error": "Not enough free seats overall for a family of 6"})

    # Choose target table T* where 2 small movable real families can vacate to reach 6 free seats.
    target_tid: str | None = None
    best_score = 10**9
    for t in tables:
        tid = t["id"]
        free = int(t["capacity"]) - used[tid]
        movs = sorted(movable_at[tid], key=lambda u: int(u["size"]))
        if len(movs) < 2:
            continue
        two_sum = int(movs[0]["size"]) + int(movs[1]["size"])
        if free + two_sum >= 6 and two_sum < best_score:
            best_score = two_sum
            target_tid = tid

    # Reserve two landing pockets on tables != target_tid for the 2 moving families.
    reserved_pockets: set[str] = set()
    if target_tid is not None:
        movs = sorted(movable_at[target_tid], key=lambda u: int(u["size"]))
        needed_pockets = [int(movs[0]["size"]), int(movs[1]["size"])]
        for need_sz in needed_pockets:
            for t in tables:
                tid = t["id"]
                if tid == target_tid or tid in reserved_pockets:
                    continue
                free = int(t["capacity"]) - used[tid]
                if need_sz <= free < 6:
                    reserved_pockets.add(tid)
                    break

    added_units: list[dict[str, Any]] = []
    added_rules: list[dict[str, Any]] = []
    new_assignments = list(prev_plan.assignments)
    existing_ids = {u["id"] for u in units}

    def add_filler_to_table(tid: str, size: int) -> None:
        nonlocal total_used
        idx = 1
        while f"U_FILL_{tid}_{idx}" in existing_ids:
            idx += 1
        uid = f"U_FILL_{tid}_{idx}"
        unit_data = {
            "id": uid,
            "label": f"Demo Filler ({tid})",
            "size": size,
            "needs": [],
            "side": "shared",
            "code": "".join(secrets.choice(_CODE_ALPHABET) for _ in range(6)),
            "status": "expected",
        }
        rule_data = {
            "id": f"R_FILL_{uid}",
            "type": "fixed_table",
            "unit_ids": [uid],
            "hard": True,
            "table_id": tid,
            "max_distance_m": None,
        }
        added_units.append(unit_data)
        added_rules.append(rule_data)
        units.append(unit_data)
        rules.append(rule_data)
        new_assignments.append((uid, tid))
        existing_ids.add(uid)
        used[tid] += size
        total_used += size

    # 1. Fill tables so no table has >= 6 free seats, and no single-family move frees 6 seats.
    for t in tables:
        tid = t["id"]
        cap = int(t["capacity"])
        free = cap - used[tid]
        movs = sorted(movable_at[tid], key=lambda u: int(u["size"]), reverse=True)
        max_single = int(movs[0]["size"]) if movs else 0

        # If this is a reserved pocket, only trim if free >= 6.
        if tid in reserved_pockets:
            while free >= 6 and (total_cap - total_used) > 6:
                sz = min(3, free - 3, (total_cap - total_used) - 6)
                if sz < 1:
                    break
                add_filler_to_table(tid, sz)
                free -= sz
            continue

        # Target table: ensure free < 6 AND free + max_single < 6 (so >= 2 families must move).
        # Non-target table: ensure free + max_single < 6 as well (so no 1-family move works there).
        limit_free = min(5, max(0, 5 - max_single))
        while free > limit_free and (total_cap - total_used) > 6:
            need_fill = free - limit_free
            sz = min(need_fill, 4, (total_cap - total_used) - 6)
            if sz < 1:
                break
            add_filler_to_table(tid, sz)
            free -= sz

    if not added_units:
        return _json_response(200, {"eventId": event_id, "added": [], "version": base_version})

    next_version = base_version + 1
    new_plan = Plan(
        version=next_version,
        assignments=new_assignments,
        moved=[],
        stats={**prev_plan.stats, "demo_filler": True},
    )
    event_obj = Event.from_dict({"id": event_id, "tables": tables, "units": units, "rules": rules})
    violations = verify_plan(event_obj, new_plan, previous_plan=prev_plan)
    if violations:
        return _json_response(400, {"error": f"Demo filler plan failed verification: {violations[0].message}"})

    with ddb_table.batch_writer() as batch:
        for u in added_units:
            batch.put_item(Item=to_ddb({"PK": pk, "SK": f"UNIT#{u['id']}", "data": u}))
        for r in added_rules:
            batch.put_item(Item=to_ddb({"PK": pk, "SK": f"RULE#{r['id']}", "data": r}))

    ddb_table.put_item(
        Item=to_ddb(
            {
                "PK": pk,
                "SK": f"PLAN#{next_version:06d}",
                "version": next_version,
                "data": new_plan.to_dict(),
            }
        ),
        ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
    )

    return _json_response(
        200,
        {"eventId": event_id, "added": [_strip_code(u) for u in added_units], "version": next_version},
    )


def _handle_delete_demo_fill(event_id: str) -> dict[str, Any]:
    import boto3

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    lock_id = f"delfill-{uuid.uuid4().hex[:12]}"
    if not _acquire_event_lock(ddb_table, pk, lock_id):
        return _json_response(409, {"error": "Another change is running"})
    try:
        return _handle_delete_demo_fill_inner(event_id, ddb_table, pk)
    finally:
        release_event_lock(ddb_table, pk, run_id=lock_id)


def _handle_delete_demo_fill_inner(event_id: str, ddb_table: Any, pk: str) -> dict[str, Any]:
    """Remove all U_FILL_ units and R_FILL_ rules, saving a verified plan version without them."""
    from boto3.dynamodb.conditions import Key
    from core.models import Event, Plan
    from core.verifier import verify_plan

    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk)}
    while True:
        resp = ddb_table.query(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]

    tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
    all_units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
    all_rules = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("RULE#")]
    filler_ids = {u["id"] for u in all_units if str(u["id"]).startswith("U_FILL_")}
    filler_rule_ids = {
        r["id"]
        for r in all_rules
        if str(r["id"]).startswith("R_FILL_")
        or any(str(uid) in filler_ids for uid in r.get("unit_ids", []))
    }

    with ddb_table.batch_writer() as batch:
        for uid in filler_ids:
            batch.delete_item(Key={"PK": pk, "SK": f"UNIT#{uid}"})
        for rid in filler_rule_ids:
            batch.delete_item(Key={"PK": pk, "SK": f"RULE#{rid}"})

    remaining_units = [u for u in all_units if u["id"] not in filler_ids]
    remaining_rules = [r for r in all_rules if r["id"] not in filler_rule_ids]
    remaining_ids = {u["id"] for u in remaining_units}
    plan_items = [i for i in items if str(i["SK"]).startswith("PLAN#")]
    new_version = None
    if plan_items and (filler_ids or filler_rule_ids):
        latest_item = max(plan_items, key=lambda it: int(it["version"]))
        base_version = int(latest_item["version"])
        prev_plan = Plan.from_dict(from_ddb(latest_item["data"]))
        filtered_assignments = [(u, t) for u, t in prev_plan.assignments if u in remaining_ids]
        next_version = base_version + 1
        new_plan = Plan(
            version=next_version,
            assignments=filtered_assignments,
            moved=[],
            stats={k: v for k, v in prev_plan.stats.items() if k != "demo_filler"},
        )
        event_obj = Event.from_dict({"id": event_id, "tables": tables, "units": remaining_units, "rules": remaining_rules})
        violations = verify_plan(event_obj, new_plan, previous_plan=prev_plan)
        if violations:
            return _json_response(400, {"error": f"Filler removal failed verification: {violations[0].message}"})
        ddb_table.put_item(
            Item=to_ddb(
                {
                    "PK": pk,
                    "SK": f"PLAN#{next_version:06d}",
                    "version": next_version,
                    "data": new_plan.to_dict(),
                }
            ),
            ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
        )
        new_version = next_version

    return _json_response(200, {"eventId": event_id, "deleted": sorted(filler_ids), "version": new_version})


def _handle_get_codes(event_id: str) -> dict[str, Any]:
    """Return printable guest code sheet (family label, size, code) with no-store cache headers."""
    import boto3

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    items = _query_event_items(ddb_table, pk)
    units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
    if not units:
        return _json_response(404, {"error": f"Event '{event_id}' not found"})

    sheet = [
        {
            "label": str(u.get("label", "")),
            "size": int(u.get("size", 0)),
            "code": str(u.get("code", "")),
        }
        for u in sorted(units, key=lambda item: str(item.get("label", "")).lower())
        if not str(u.get("id", "")).startswith("U_FILL_")
    ]
    return _json_response(
        200,
        {"eventId": event_id, "codes": sheet},
        extra_headers={"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"},
    )


def _handle_rotate_codes(event_id: str) -> dict[str, Any]:
    """Generate fresh random 8-char codes for every unit in the event, invalidating old codes immediately."""
    import boto3

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    lock_id = f"rotate-{uuid.uuid4().hex[:12]}"
    if not _acquire_event_lock(ddb_table, pk, lock_id):
        return _json_response(409, {"error": "Another change is running"})

    try:
        items = _query_event_items(ddb_table, pk)
        unit_items = [i for i in items if str(i["SK"]).startswith("UNIT#")]
        if not unit_items:
            return _json_response(404, {"error": f"Event '{event_id}' not found"})
        with ddb_table.batch_writer() as batch:
            for item in unit_items:
                u_data = from_ddb(item["data"])
                u_data["code"] = _generate_guest_code()
                batch.put_item(Item=to_ddb({"PK": pk, "SK": item["SK"], "data": u_data}))
        return _json_response(200, {"eventId": event_id, "rotated": len(unit_items)})
    finally:
        release_event_lock(ddb_table, pk, run_id=lock_id)


def _handle_reset_arrivals(event_id: str) -> dict[str, Any]:
    """Reset all arrived units in the event back to expected."""
    import boto3

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    lock_id = f"resetarr-{uuid.uuid4().hex[:12]}"
    if not _acquire_event_lock(ddb_table, pk, lock_id):
        return _json_response(409, {"error": "Another change is running"})

    try:
        items = _query_event_items(ddb_table, pk)
        unit_items = [i for i in items if str(i["SK"]).startswith("UNIT#")]
        if not unit_items:
            return _json_response(404, {"error": f"Event '{event_id}' not found"})
        reset_count = 0
        with ddb_table.batch_writer() as batch:
            for item in unit_items:
                u_data = from_ddb(item["data"])
                if u_data.get("status") != "expected":
                    u_data["status"] = "expected"
                    batch.put_item(Item=to_ddb({"PK": pk, "SK": item["SK"], "data": u_data}))
                    reset_count += 1
        return _json_response(200, {"eventId": event_id, "reset": reset_count, "totalUnits": len(unit_items)})
    finally:
        release_event_lock(ddb_table, pk, run_id=lock_id)


def _handle_checkin(event_id: str, raw_body: str) -> dict[str, Any]:
    """Public idempotent guest check-in by 8-char code; returns only that family's table label and path geometry."""
    import boto3

    if not raw_body:
        return _json_response(404, {"error": "Invalid or unknown check-in code"})
    try:
        body = json.loads(raw_body)
    except Exception:
        return _json_response(404, {"error": "Invalid or unknown check-in code"})

    raw_code = str(body.get("code", "")).strip().upper()
    if not _CODE_RE.fullmatch(raw_code):
        return _json_response(404, {"error": "Invalid or unknown check-in code"})

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    items = _query_event_items(ddb_table, pk)
    tables = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("TABLE#")]
    units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
    plan_items = [i for i in items if str(i["SK"]).startswith("PLAN#")]
    if not tables or not units:
        return _json_response(404, {"error": "Invalid or unknown check-in code"})

    matched_unit: dict[str, Any] | None = None
    for u in units:
        candidate = str(u.get("code", "")).strip().upper()
        if hmac.compare_digest(raw_code, candidate):
            matched_unit = u

    if matched_unit is None:
        return _json_response(404, {"error": "Invalid or unknown check-in code"})

    if not plan_items:
        return _json_response(409, {"error": "Seating plan is not ready yet"})

    latest_plan = from_ddb(max(plan_items, key=lambda it: int(it["version"])).get("data", {}))
    assigned_tid = next(
        (str(tid) for uid, tid in latest_plan.get("assignments", []) if str(uid) == str(matched_unit["id"])),
        None,
    )
    if not assigned_tid:
        return _json_response(409, {"error": "Seating plan is not ready yet"})

    table_by_id = {str(t["id"]): t for t in tables}
    assigned_table = table_by_id.get(assigned_tid)
    if not assigned_table:
        return _json_response(409, {"error": "Seating plan is not ready yet"})

    if matched_unit.get("status") != "arrived":
        updated_unit = dict(matched_unit)
        updated_unit["status"] = "arrived"
        ddb_table.put_item(
            Item=to_ddb({"PK": pk, "SK": f"UNIT#{matched_unit['id']}", "data": updated_unit})
        )

    def _public_table(t: dict[str, Any]) -> dict[str, Any]:
        return {
            "label": str(t.get("label") or t["id"]),
            "x": float(t["x"]),
            "y": float(t["y"]),
            "capacity": int(t["capacity"]),
            "wheelchair_spots": int(t["wheelchair_spots"]),
            "side": str(t["side"]),
        }

    return _json_response(
        200,
        {
            "eventId": event_id,
            "unit": {
                "label": str(matched_unit["label"]),
                "size": int(matched_unit["size"]),
                "needs": list(matched_unit.get("needs", [])),
            },
            "table": _public_table(assigned_table),
            "tables": [_public_table(t) for t in tables],
        },
        extra_headers={"Cache-Control": "no-store"},
    )


def lambda_handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    """HTTP API Lambda router for health, guests upload, units, demo-fill, overview, plan, and solve."""
    http = event.get("requestContext", {}).get("http", {})
    method = http.get("method") or event.get("httpMethod", "GET")
    path = http.get("path") or event.get("path", "/health")

    if method == "GET" and path == "/health":
        return _json_response(200, {"status": "ok"})

    path_params = event.get("pathParameters") or {}
    event_id = path_params.get("id")

    if method == "POST" and path.endswith("/checkin"):
        if not event_id:
            return _json_response(404, {"error": "Invalid or unknown check-in code"})
        return _handle_checkin(event_id, event.get("body") or "")

    headers = event.get("headers") or {}
    if not _is_authorized(headers):
        return _json_response(401, {"error": "Unauthorized"})

    if not event_id:
        return _json_response(400, {"error": "Missing event id"})

    if method == "GET" and path.endswith("/codes"):
        return _handle_get_codes(event_id)

    if method == "POST" and path.endswith("/codes:rotate"):
        return _handle_rotate_codes(event_id)

    if method == "POST" and path.endswith("/arrivals:reset"):
        return _handle_reset_arrivals(event_id)

    if method == "POST" and path.endswith("/guests"):
        return _handle_upload_guests(event_id, event.get("body") or "")

    if method == "POST" and path.endswith("/units"):
        return _handle_add_unit(event_id, event.get("body") or "")

    unit_id = path_params.get("unitId")
    if method == "DELETE" and unit_id:
        return _handle_delete_unit(event_id, unit_id)

    if method == "POST" and path.endswith("/rules"):
        return _handle_add_rule(event_id, event.get("body") or "")

    rule_id = path_params.get("ruleId")
    if method == "DELETE" and rule_id:
        return _handle_delete_rule(event_id, rule_id)

    if method == "POST" and path.endswith("/demo-fill"):
        return _handle_demo_fill(event_id)

    if method == "DELETE" and path.endswith("/demo-fill"):
        return _handle_delete_demo_fill(event_id)

    if method == "GET" and path.endswith("/overview"):
        return _handle_get_overview(event_id)

    if method == "GET" and path.endswith("/plan"):
        return _handle_get_plan(event_id)

    if method == "POST" and path.endswith("/solve"):
        return _handle_start_solve(event_id, event.get("body") or "")

    run_id = path_params.get("runId")
    if method == "GET" and run_id:
        return _handle_get_solve_status(event_id, run_id)

    return _json_response(404, {"error": "Not found"})
