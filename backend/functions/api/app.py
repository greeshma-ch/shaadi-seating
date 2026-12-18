from __future__ import annotations

import hmac
import json
import os
import uuid
from typing import Any

from core.ddb import from_ddb, to_ddb

_CACHED_PASSCODE: str | None = None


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
        "savedVersion": run_item.get("savedVersion"),
        "conflicts": run_item.get("conflicts", []),
        "stats": run_item.get("stats", {}),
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


def lambda_handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    """HTTP API Lambda router for health, guests upload, overview, plan, and solve workflow."""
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
