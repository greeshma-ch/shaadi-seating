from __future__ import annotations

import hmac
import json
import os
from decimal import Decimal
from typing import Any

_CACHED_PASSCODE: str | None = None


def _json_response(status_code: int, body: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(body, default=_json_default),
    }


def _json_default(obj: Any) -> Any:
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")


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

    payload = json.loads(raw_body, parse_float=Decimal)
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


def lambda_handler(event: dict[str, Any], context: object) -> dict[str, Any]:
    """HTTP API Lambda router for health, guests upload, and plan retrieval."""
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

    if method == "GET" and path.endswith("/plan"):
        return _handle_get_plan(event_id)

    return _json_response(404, {"error": "Not found"})
