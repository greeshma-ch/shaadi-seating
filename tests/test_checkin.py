from __future__ import annotations

import json
import sys
import threading
import types
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from core.models import Event, Plan, Unit
from data.generate import generate_aisle_event
from solver.model import solve

_REPO_ROOT = Path(__file__).resolve().parent.parent


class _ThreadSafeFakeTable:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.items: dict[tuple[str, str], dict[str, Any]] = {}

    def put_item(self, Item: dict[str, Any], ConditionExpression: str | None = None, ExpressionAttributeValues: dict[str, Any] | None = None) -> None:
        from test_rules_api import _FakeClientError

        with self._lock:
            key = (Item["PK"], Item["SK"])
            if ConditionExpression and "attribute_not_exists(PK)" in ConditionExpression:
                if key in self.items:
                    if "expiresAt < :now" in ConditionExpression and ExpressionAttributeValues:
                        if int(self.items[key].get("expiresAt", 0)) >= int(ExpressionAttributeValues[":now"]):
                            raise _FakeClientError("ConditionalCheckFailedException")
                    else:
                        raise _FakeClientError("ConditionalCheckFailedException")
            self.items[key] = dict(Item)

    def get_item(self, Key: dict[str, str]) -> dict[str, Any]:
        with self._lock:
            it = self.items.get((Key["PK"], Key["SK"]))
            return {"Item": dict(it)} if it else {}

    def delete_item(self, Key: dict[str, str], ConditionExpression: str | None = None, ExpressionAttributeValues: dict[str, Any] | None = None) -> None:
        with self._lock:
            self.items.pop((Key["PK"], Key["SK"]), None)

    def query(self, **kwargs: Any) -> dict[str, Any]:
        expr = kwargs.get("KeyConditionExpression")
        pk_val = None
        sk_prefix = ""
        if hasattr(expr, "_values"):
            vals = expr._values
            if len(vals) == 2 and hasattr(vals[0], "_values"):
                pk_val = vals[0]._values[1]
                sk_prefix = vals[1]._values[1]
            elif len(vals) == 2:
                pk_val = vals[1]
        with self._lock:
            matched = [
                dict(v)
                for (pk, sk), v in sorted(self.items.items())
                if (pk_val is None or pk == pk_val) and sk.startswith(sk_prefix)
            ]
        return {"Items": matched, "Count": len(matched)}

    def batch_writer(self):
        tbl = self

        class _Batch:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def put_item(self, Item: dict[str, Any]) -> None:
                tbl.put_item(Item)

            def delete_item(self, Key: dict[str, str]) -> None:
                tbl.delete_item(Key)

        return _Batch()


def _install_mocks(monkeypatch, tbl: _ThreadSafeFakeTable):
    from test_rules_api import _FakeClientError, _load_api_module
    from test_step_functions import _FakeKey

    api_app = _load_api_module()
    monkeypatch.setattr(api_app, "_get_expected_passcode", lambda: "secret-pass")
    monkeypatch.setenv("TABLE_NAME", "tbl")
    monkeypatch.setenv("BUCKET_NAME", "bkt")

    botocore_mod = types.ModuleType("botocore")
    botocore_exc = types.ModuleType("botocore.exceptions")
    botocore_exc.ClientError = _FakeClientError  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "botocore", botocore_mod)
    monkeypatch.setitem(sys.modules, "botocore.exceptions", botocore_exc)

    boto3_ddb = types.ModuleType("boto3.dynamodb")
    boto3_cond = types.ModuleType("boto3.dynamodb.conditions")
    boto3_cond.Key = _FakeKey  # type: ignore[attr-defined]

    class _FakeS3:
        def put_object(self, **kwargs):
            return {}

    class _FakeDdb:
        def Table(self, name):
            return tbl

    boto3_mod = types.ModuleType("boto3")
    boto3_mod.resource = lambda svc: _FakeDdb()  # type: ignore[attr-defined]
    boto3_mod.client = lambda svc: _FakeS3()  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "boto3", boto3_mod)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb", boto3_ddb)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb.conditions", boto3_cond)
    return api_app


def test_upload_ignores_seeded_codes_rotate_invalidates_and_checkin_flow(monkeypatch) -> None:
    tbl = _ThreadSafeFakeTable()
    api_app = _install_mocks(monkeypatch, tbl)
    ev, plan = generate_aisle_event(42)
    old_seeded_code = ev.units[0].code
    headers = {"X-Planner-Passcode": "secret-pass"}

    # Upload guests with old seeded codes -> server generates 8-char random codes ignoring payload
    up = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/guests"}},
            "pathParameters": {"id": ev.id},
            "headers": headers,
            "body": json.dumps({
                "tables": [t.to_dict() for t in ev.tables],
                "units": [u.to_dict() for u in ev.units],
                "rules": [r.to_dict() for r in ev.rules],
            }),
        },
        None,
    )
    assert up["statusCode"] == 200
    tbl.put_item({"PK": f"EVENT#{ev.id}", "SK": f"PLAN#{plan.version:06d}", "version": plan.version, "data": plan.to_dict()})

    # GET /codes requires passcode and sets no-store
    assert api_app.lambda_handler({"requestContext": {"http": {"method": "GET", "path": f"/events/{ev.id}/codes"}}, "pathParameters": {"id": ev.id}, "headers": {}}, None)["statusCode"] == 401
    sheet_resp = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "GET", "path": f"/events/{ev.id}/codes"}}, "pathParameters": {"id": ev.id}, "headers": headers},
        None,
    )
    assert sheet_resp["statusCode"] == 200
    assert "no-store" in sheet_resp["headers"].get("Cache-Control", "")
    codes = json.loads(sheet_resp["body"])["codes"]
    assert len(codes) == len(ev.units)
    for c in codes:
        assert api_app._CODE_RE.fullmatch(c["code"])
        assert "id" not in c
    target_entry = next(c for c in codes if c["label"] == ev.units[0].label)
    assert target_entry["code"] != old_seeded_code

    # Malformed, missing, unknown, and all 5 bundled demo codes return identical generic 404
    expected_404 = {"error": "Invalid or unknown check-in code"}
    for bad_body in [
        "",
        "{}",
        json.dumps({"code": ""}),
        json.dumps({"code": "SHORT"}),
        json.dumps({"code": "DEMO2026"}),
        json.dumps({"code": "DEMOMELA"}),
        json.dumps({"code": "DEMOBARAAT"}),
        json.dumps({"code": "DEMOCALM"}),
        json.dumps({"code": "DEMOWHEEL"}),
        json.dumps({"code": old_seeded_code}),
        json.dumps({"code": "ZZZZZZZZ"}),
    ]:
        r = api_app.lambda_handler(
            {"requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/checkin"}}, "pathParameters": {"id": ev.id}, "body": bad_body},
            None,
        )
        assert r["statusCode"] == 404
        assert json.loads(r["body"]) == expected_404

    # Public check-in (no passcode) succeeds, marks arrived, returns table label only (no internal IDs, no codes, no other families)
    ok = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/checkin"}}, "pathParameters": {"id": ev.id}, "body": json.dumps({"code": target_entry["code"].lower()})},
        None,
    )
    assert ok["statusCode"] == 200
    ok_body = json.loads(ok["body"])
    assert ok_body["unit"]["label"] == target_entry["label"]
    assert "id" not in ok_body["unit"] and "code" not in ok_body["unit"]
    assert "id" not in ok_body["table"]
    assert ok_body["table"]["label"] in {t.label for t in ev.tables}
    assert all("id" not in t for t in ok_body["tables"])
    assert tbl.get_item({"PK": f"EVENT#{ev.id}", "SK": f"UNIT#{ev.units[0].id}"})["Item"]["data"]["status"] == "arrived"

    # Idempotent repeated check-in
    ok2 = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/checkin"}}, "pathParameters": {"id": ev.id}, "body": json.dumps({"code": target_entry["code"]})},
        None,
    )
    assert ok2["statusCode"] == 200

    # Concurrent check-ins
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(
            pool.map(
                lambda c: api_app.lambda_handler(
                    {"requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/checkin"}}, "pathParameters": {"id": ev.id}, "body": json.dumps({"code": c})},
                    None,
                )["statusCode"],
                [codes[i % 5]["code"] for i in range(20)],
            )
        )
    assert all(sc == 200 for sc in results)

    # Rotate codes invalidates old code immediately
    rot = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/codes:rotate"}}, "pathParameters": {"id": ev.id}, "headers": headers},
        None,
    )
    assert rot["statusCode"] == 200
    old_after_rot = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/checkin"}}, "pathParameters": {"id": ev.id}, "body": json.dumps({"code": target_entry["code"]})},
        None,
    )
    assert old_after_rot["statusCode"] == 404

    # Reset arrivals restores all units to expected
    rst = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/arrivals:reset"}}, "pathParameters": {"id": ev.id}, "headers": headers},
        None,
    )
    assert rst["statusCode"] == 200
    assert json.loads(rst["body"])["reset"] >= 1
    assert tbl.get_item({"PK": f"EVENT#{ev.id}", "SK": f"UNIT#{ev.units[0].id}"})["Item"]["data"]["status"] == "expected"


def test_arrived_unit_never_moved_by_solve() -> None:
    ev, witness = generate_aisle_event(42)
    arrived_uid = ev.units[0].id
    orig_tid = dict(witness.assignments)[arrived_uid]
    units_with_arrived = [
        Unit(
            id=u.id,
            label=u.label,
            size=u.size,
            needs=u.needs,
            side=u.side,
            code=u.code,
            status="arrived" if u.id == arrived_uid else "expected",
        )
        for u in ev.units
    ]
    late = Unit(id="U_LATE_CHK", label="Late Check", size=4, needs=[], side="bride", status="expected")
    ev2 = Event(id=ev.id, tables=ev.tables, units=units_with_arrived + [late], rules=ev.rules)
    res = solve(ev2, previous_plan=witness, time_limit_s=15.0, seed=42)
    assert res.plan is not None
    assert dict(res.plan.assignments)[arrived_uid] == orig_tid
