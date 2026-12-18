from __future__ import annotations

import hmac
import json
import os
import re
import secrets
import uuid
from typing import Any

from core.ddb import from_ddb, to_ddb

_CACHED_PASSCODE: str | None = None
_ALLOWED_NEEDS = {"wheelchair", "elderly"}
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _json_response(status_code: int, body: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": {"Content-Type": "application/json"},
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
            batch.put_item(Item={"PK": pk, "SK": f"UNIT#{u['id']}", "data": u})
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


def _handle_start_solve(event_id: str, raw_body: str) -> dict[str, Any]:
    import boto3

    state_machine_arn = os.environ["STATE_MACHINE_ARN"]
    run_id = str(uuid.uuid4())
    body = json.loads(raw_body) if raw_body else {}
    seed = int(body.get("seed", 42))

    sfn = boto3.client("stepfunctions")
    sfn.start_execution(
        stateMachineArn=state_machine_arn,
        name=run_id,
        input=json.dumps({"eventId": event_id, "runId": run_id, "seed": seed}),
    )
    return _json_response(202, {"eventId": event_id, "runId": run_id, "executionId": run_id})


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
    rules = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("RULE#")]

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

    req_id = re.sub(r"[^A-Za-z0-9_-]", "", str(body.get("requestId", "")))[:24]
    if not req_id:
        req_id = uuid.uuid4().hex[:12]
    unit_id = f"U_LATE_{req_id}"
    code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(6))

    unit_data = {
        "id": unit_id,
        "label": label,
        "size": raw_size,
        "needs": needs,
        "side": "shared",
        "code": code,
        "status": "expected",
    }

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    sk = f"UNIT#{unit_id}"
    try:
        ddb_table.put_item(
            Item=to_ddb({"PK": pk, "SK": sk, "data": unit_data}),
            ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            existing = ddb_table.get_item(Key={"PK": pk, "SK": sk}).get("Item", {})
            return _json_response(200, {"eventId": event_id, "unit": _strip_code(from_ddb(existing.get("data", unit_data)))})
        raise

    return _json_response(201, {"eventId": event_id, "unit": _strip_code(unit_data)})


def _handle_delete_unit(event_id: str, unit_id: str) -> dict[str, Any]:
    import boto3
    from botocore.exceptions import ClientError

    if not unit_id.startswith(("U_LATE_", "U_FILL_")):
        return _json_response(400, {"error": "Only U_LATE_ or U_FILL_ units may be deleted"})

    ddb_table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    pk = f"EVENT#{event_id}"
    sk = f"UNIT#{unit_id}"
    try:
        ddb_table.delete_item(
            Key={"PK": pk, "SK": sk},
            ConditionExpression="attribute_exists(PK) AND attribute_exists(SK)",
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return _json_response(404, {"error": "Unit not found"})
        raise

    return _json_response(200, {"eventId": event_id, "deleted": unit_id})


def _handle_demo_fill(event_id: str) -> dict[str, Any]:
    """Add U_FILL_ units and seat them directly in a verified new plan version."""
    import boto3
    from boto3.dynamodb.conditions import Key
    from core.models import Event, Plan
    from core.verifier import verify_plan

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
    units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
    rules = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("RULE#")]
    if not tables:
        return _json_response(404, {"error": f"Event '{event_id}' not found"})

    plan_items = [i for i in items if str(i["SK"]).startswith("PLAN#")]
    if not plan_items:
        return _json_response(400, {"error": "Solve an initial plan before adding demo filler"})

    latest_item = max(plan_items, key=lambda it: int(it["version"]))
    base_version = int(latest_item["version"])
    prev_plan = Plan.from_dict(from_ddb(latest_item["data"]))

    used = {t["id"]: 0 for t in tables}
    unit_sizes = {u["id"]: int(u["size"]) for u in units}
    for uid, tid in prev_plan.assignments:
        if tid in used and uid in unit_sizes:
            used[tid] += unit_sizes[uid]

    total_cap = sum(int(t["capacity"]) for t in tables)
    total_used = sum(used.values())
    if total_cap - total_used < 6:
        return _json_response(400, {"error": "Not enough free seats overall for a family of 6"})

    added: list[dict[str, Any]] = []
    new_assignments = list(prev_plan.assignments)
    existing_ids = {u["id"] for u in units}

    for t in tables:
        tid = t["id"]
        free = int(t["capacity"]) - used[tid]
        idx = 1
        while free >= 6:
            # Leave >= 3 free seats on this table and >= 6 overall
            max_allowed = (total_cap - total_used) - 6
            if max_allowed <= 0:
                break
            size = min(3, free - 3, max_allowed)
            if size < 1:
                size = min(free - 5, max_allowed)
            if size < 1:
                break
            uid = f"U_FILL_{tid}_{idx}"
            idx += 1
            if uid in existing_ids:
                continue
            unit_data = {
                "id": uid,
                "label": f"Demo Filler ({tid})",
                "size": size,
                "needs": [],
                "side": "shared",
                "code": "".join(secrets.choice(_CODE_ALPHABET) for _ in range(6)),
                "status": "expected",
            }
            added.append(unit_data)
            units.append(unit_data)
            new_assignments.append((uid, tid))
            existing_ids.add(uid)
            used[tid] += size
            total_used += size
            free -= size

    if not added:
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
        for u in added:
            batch.put_item(Item=to_ddb({"PK": pk, "SK": f"UNIT#{u['id']}", "data": u}))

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
        {"eventId": event_id, "added": [_strip_code(u) for u in added], "version": next_version},
    )


def _handle_delete_demo_fill(event_id: str) -> dict[str, Any]:
    """Remove all U_FILL_ units and save a verified plan version without them."""
    import boto3
    from boto3.dynamodb.conditions import Key
    from core.models import Event, Plan
    from core.verifier import verify_plan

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
    all_units = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("UNIT#")]
    rules = [from_ddb(i["data"]) for i in items if str(i["SK"]).startswith("RULE#")]
    filler_ids = {u["id"] for u in all_units if str(u["id"]).startswith("U_FILL_")}

    with ddb_table.batch_writer() as batch:
        for uid in filler_ids:
            batch.delete_item(Key={"PK": pk, "SK": f"UNIT#{uid}"})

    remaining_units = [u for u in all_units if u["id"] not in filler_ids]
    remaining_ids = {u["id"] for u in remaining_units}
    plan_items = [i for i in items if str(i["SK"]).startswith("PLAN#")]
    new_version = None
    if plan_items and filler_ids:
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
        event_obj = Event.from_dict({"id": event_id, "tables": tables, "units": remaining_units, "rules": rules})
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


def lambda_handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    """HTTP API Lambda router for health, guests upload, units, demo-fill, overview, plan, and solve."""
    http = event.get("requestContext", {}).get("http", {})
    method = http.get("method") or event.get("httpMethod", "GET")
    path = http.get("path") or event.get("path", "/health")

    if method == "GET" and path == "/health":
        return _json_response(200, {"status": "ok"})

    headers = event.get("headers") or {}
    if not _is_authorized(headers):
        return _json_response(401, {"error": "Unauthorized"})

    path_params = event.get("pathParameters") or {}
    event_id = path_params.get("id")
    if not event_id:
        return _json_response(400, {"error": "Missing event id"})

    if method == "POST" and path.endswith("/guests"):
        return _handle_upload_guests(event_id, event.get("body") or "")

    if method == "POST" and path.endswith("/units"):
        return _handle_add_unit(event_id, event.get("body") or "")

    unit_id = path_params.get("unitId")
    if method == "DELETE" and unit_id:
        return _handle_delete_unit(event_id, unit_id)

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
