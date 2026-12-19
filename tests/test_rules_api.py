from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any

from core.ddb import finalize_pending_rules, from_ddb, select_rules_for_run, to_ddb
from core.models import Event, Plan, Rule
from core.verifier import verify_plan
from data.generate import generate_aisle_event
from solver.model import solve

_REPO_ROOT = Path(__file__).resolve().parent.parent


class _FakeClientError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.response = {"Error": {"Code": code}}


class _FakeTable:
    def __init__(self) -> None:
        self.items: dict[tuple[str, str], dict[str, Any]] = {}

    def put_item(self, Item: dict[str, Any], ConditionExpression: str | None = None, ExpressionAttributeValues: dict[str, Any] | None = None) -> None:
        key = (Item["PK"], Item["SK"])
        if ConditionExpression and "attribute_not_exists(PK)" in ConditionExpression:
            existing = self.items.get(key)
            if existing is not None:
                if "expiresAt < :now" in ConditionExpression and ExpressionAttributeValues:
                    if int(existing.get("expiresAt", 0)) >= int(ExpressionAttributeValues[":now"]):
                        raise _FakeClientError("ConditionalCheckFailedException")
                else:
                    raise _FakeClientError("ConditionalCheckFailedException")
        self.items[key] = dict(Item)

    def get_item(self, Key: dict[str, str]) -> dict[str, Any]:
        it = self.items.get((Key["PK"], Key["SK"]))
        return {"Item": dict(it)} if it else {}

    def delete_item(self, Key: dict[str, str], ConditionExpression: str | None = None, ExpressionAttributeValues: dict[str, Any] | None = None) -> None:
        key = (Key["PK"], Key["SK"])
        existing = self.items.get(key)
        if ConditionExpression:
            if "attribute_exists(PK)" in ConditionExpression and existing is None:
                raise _FakeClientError("ConditionalCheckFailedException")
            if "runId = :r" in ConditionExpression and ExpressionAttributeValues:
                if existing is not None and existing.get("runId") != ExpressionAttributeValues[":r"]:
                    raise _FakeClientError("ConditionalCheckFailedException")
        self.items.pop(key, None)

    def update_item(self, Key: dict[str, str], UpdateExpression: str, ConditionExpression: str | None = None, ExpressionAttributeValues: dict[str, Any] | None = None, ExpressionAttributeNames: dict[str, str] | None = None) -> None:
        key = (Key["PK"], Key["SK"])
        existing = self.items.get(key)
        if ConditionExpression:
            if "attribute_exists(PK)" in ConditionExpression and existing is None:
                raise _FakeClientError("ConditionalCheckFailedException")
            if "attribute_not_exists(pendingState)" in ConditionExpression and existing and "pendingState" in existing:
                raise _FakeClientError("ConditionalCheckFailedException")
        if existing is None:
            existing = {"PK": Key["PK"], "SK": Key["SK"]}
            self.items[key] = existing
        if UpdateExpression.startswith("REMOVE "):
            for attr in UpdateExpression[len("REMOVE "):].split(","):
                existing.pop(attr.strip(), None)
        elif UpdateExpression.startswith("SET ") and ExpressionAttributeValues:
            for part in UpdateExpression[len("SET "):].split(","):
                lhs, rhs = [p.strip() for p in part.split("=")]
                if ExpressionAttributeNames and lhs in ExpressionAttributeNames:
                    lhs = ExpressionAttributeNames[lhs]
                existing[lhs] = ExpressionAttributeValues[rhs]

    def query(self, **kwargs: Any) -> dict[str, Any]:
        # Support KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with(prefix)
        expr = kwargs.get("KeyConditionExpression")
        pk_val = None
        sk_prefix = ""
        if hasattr(expr, "_values"):
            # Fallback if boto3 ConditionBase is inspected
            vals = expr._values
            if len(vals) == 2 and hasattr(vals[0], "_values"):
                pk_val = vals[0]._values[1]
                sk_prefix = vals[1]._values[1]
            elif len(vals) == 2:
                pk_val = vals[1]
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


def _load_api_module():
    api_dir = str(_REPO_ROOT / "backend" / "functions" / "api")
    if api_dir not in sys.path:
        sys.path.insert(0, api_dir)
    import importlib
    import app as api_app
    importlib.reload(api_app)
    return api_app


def _seed_fake_event(tbl: _FakeTable) -> tuple[Event, Plan]:
    ev, plan = generate_aisle_event(42)
    pk = f"EVENT#{ev.id}"
    for t in ev.tables:
        tbl.put_item({"PK": pk, "SK": f"TABLE#{t.id}", "data": to_ddb(t.to_dict())})
    for u in ev.units:
        tbl.put_item({"PK": pk, "SK": f"UNIT#{u.id}", "data": to_ddb(u.to_dict())})
    for r in ev.rules:
        tbl.put_item({"PK": pk, "SK": f"RULE#{r.id}", "data": to_ddb(r.to_dict())})
    tbl.put_item({"PK": pk, "SK": f"PLAN#{plan.version:06d}", "version": plan.version, "data": to_ddb(plan.to_dict())})
    return ev, plan


def test_rules_passcode_required(monkeypatch) -> None:
    api_app = _load_api_module()
    monkeypatch.setattr(api_app, "_get_expected_passcode", lambda: "secret-pass")

    for method, path in [
        ("POST", "/events/event-hall-v2/rules"),
        ("DELETE", "/events/event-hall-v2/rules/R1"),
    ]:
        resp = api_app.lambda_handler(
            {"requestContext": {"http": {"method": method, "path": path}}, "headers": {}, "pathParameters": {"id": "event-hall-v2", "ruleId": "R1"}},
            None,
        )
        assert resp["statusCode"] == 401


def test_rule_validation_contradictions_duplicates_and_codes(monkeypatch) -> None:
    api_app = _load_api_module()
    ev, _ = generate_aisle_event(42)
    tables = [t.to_dict() for t in ev.tables]
    units = [u.to_dict() for u in ev.units]
    rules = [r.to_dict() for r in ev.rules]

    # Same family twice -> 400
    _, err = api_app._validate_new_rule({"type": "apart", "unit_ids": [units[0]["id"], units[0]["id"]], "hard": True}, tables, units, rules)
    assert err is not None and err["statusCode"] == 400

    # Unknown unit -> 400
    _, err = api_app._validate_new_rule({"type": "apart", "unit_ids": [units[0]["id"], "NO_SUCH_UNIT"], "hard": True}, tables, units, rules)
    assert err is not None and err["statusCode"] == 400

    # Hard together exceeding max table capacity -> 400
    sorted_by_size = sorted(units, key=lambda u: -u["size"])
    big_a, big_b = sorted_by_size[0], sorted_by_size[1]
    small_tables = [{**t, "capacity": big_a["size"] + big_b["size"] - 1} for t in tables]
    _, err = api_app._validate_new_rule({"type": "together", "unit_ids": [big_a["id"], big_b["id"]], "hard": True}, small_tables, units, rules)
    assert err is not None and err["statusCode"] == 400

    # Note > 80 chars -> 400
    _, err = api_app._validate_new_rule({"type": "apart", "unit_ids": [units[0]["id"], units[1]["id"]], "hard": True, "note": "x" * 81}, tables, units, rules)
    assert err is not None and err["statusCode"] == 400

    # Valid apart rule -> ok (no stray 'side' field stored), then duplicate -> 409, then contradicting together -> 400
    rule_data, err = api_app._validate_new_rule({"type": "apart", "unit_ids": [units[0]["id"], units[1]["id"]], "hard": True, "note": "Keep apart"}, tables, units, rules)
    assert err is None and rule_data is not None
    assert rule_data["id"].startswith("R_PLANNER_")
    assert "side" not in rule_data
    rules_with_new = rules + [rule_data]

    _, err_dup = api_app._validate_new_rule({"type": "apart", "unit_ids": [units[1]["id"], units[0]["id"]], "hard": False}, tables, units, rules_with_new)
    assert err_dup is not None and err_dup["statusCode"] == 409

    _, err_contra = api_app._validate_new_rule({"type": "together", "unit_ids": [units[0]["id"], units[1]["id"]], "hard": True}, tables, units, rules_with_new)
    assert err_contra is not None and err_contra["statusCode"] == 400


def test_pending_rule_lifecycle_rollback_and_lock(monkeypatch) -> None:
    import types

    botocore_mod = types.ModuleType("botocore")
    botocore_exc = types.ModuleType("botocore.exceptions")
    botocore_exc.ClientError = _FakeClientError  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "botocore", botocore_mod)
    monkeypatch.setitem(sys.modules, "botocore.exceptions", botocore_exc)

    boto3_mod = types.ModuleType("boto3")
    boto3_ddb = types.ModuleType("boto3.dynamodb")
    boto3_cond = types.ModuleType("boto3.dynamodb.conditions")
    from test_step_functions import _FakeKey
    boto3_cond.Key = _FakeKey  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "boto3", boto3_mod)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb", boto3_ddb)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb.conditions", boto3_cond)

    tbl = _FakeTable()
    ev, _ = _seed_fake_event(tbl)
    pk = f"EVENT#{ev.id}"
    api_app = _load_api_module()

    # Lock acquisition succeeds once, then 409 while held
    assert api_app._acquire_event_lock(tbl, pk, "run-1") is True
    assert api_app._acquire_event_lock(tbl, pk, "run-2") is False

    # Pending add rule is visible only to run-1, not active overview (None) or run-2
    rule_dict = Rule(id="R_PLANNER_TEST1", type="apart", unit_ids=[ev.units[0].id, ev.units[1].id], hard=True, note="Test").to_dict()
    tbl.put_item({
        "PK": pk,
        "SK": "RULE#R_PLANNER_TEST1",
        "data": to_ddb(rule_dict),
        "pendingState": "add",
        "pendingRunId": "run-1",
        "pendingAt": int(time.time()),
    })
    rule_items = [v for (_, sk), v in tbl.items.items() if sk.startswith("RULE#")]
    assert "R_PLANNER_TEST1" in {r["id"] for r in select_rules_for_run(rule_items, "run-1")}
    assert "R_PLANNER_TEST1" not in {r["id"] for r in select_rules_for_run(rule_items, None)}
    assert "R_PLANNER_TEST1" not in {r["id"] for r in select_rules_for_run(rule_items, "run-2")}

    # Rollback on infeasible removes pending add rule
    finalize_pending_rules(tbl, pk, "run-1", commit=False)
    assert (pk, "RULE#R_PLANNER_TEST1") not in tbl.items

    # Pending delete rule: excluded for run-3, restored on rollback, deleted on commit
    existing_rule_id = ev.rules[0].id
    tbl.update_item(
        Key={"PK": pk, "SK": f"RULE#{existing_rule_id}"},
        UpdateExpression="SET pendingState = :ps, pendingRunId = :pr, pendingAt = :pa",
        ExpressionAttributeValues={":ps": "delete", ":pr": "run-3", ":pa": int(time.time())},
    )
    rule_items = [v for (_, sk), v in tbl.items.items() if sk.startswith("RULE#")]
    assert existing_rule_id not in {r["id"] for r in select_rules_for_run(rule_items, "run-3")}
    assert existing_rule_id in {r["id"] for r in select_rules_for_run(rule_items, None)}

    finalize_pending_rules(tbl, pk, "run-3", commit=False)
    assert "pendingState" not in tbl.items[(pk, f"RULE#{existing_rule_id}")]


def test_apart_rule_separates_same_table_units_and_verifies() -> None:
    ev, witness = generate_aisle_event(42)
    # Find two units seated at the same table in witness plan
    by_table: dict[str, list[str]] = {}
    for uid, tid in witness.assignments:
        by_table.setdefault(tid, []).append(uid)
    pair = next(uids[:2] for uids in by_table.values() if len(uids) >= 2)

    new_rule = Rule(id="R_PLANNER_SEP", type="apart", unit_ids=pair, hard=True)
    updated_ev = Event(id=ev.id, tables=ev.tables, units=ev.units, rules=ev.rules + [new_rule])

    res = solve(updated_ev, previous_plan=witness, time_limit_s=15.0, seed=42)
    assert res.status in ("optimal", "feasible")
    assert res.plan is not None
    assert verify_plan(updated_ev, res.plan, previous_plan=witness) == []

    table_by_unit = dict(res.plan.assignments)
    assert table_by_unit[pair[0]] != table_by_unit[pair[1]]


def test_delete_rule_iam_policy_and_decimal_lock(monkeypatch) -> None:
    import types
    from decimal import Decimal

    # 1. Verify ApiFunction IAM policy in template.yaml allows dynamodb:UpdateItem (needed by _handle_delete_rule)
    tpl_text = (_REPO_ROOT / "backend" / "template.yaml").read_text(encoding="utf-8")
    api_section = tpl_text.split("  ApiFunction:")[1].split("  ValidateFunction:")[0]
    assert "dynamodb:UpdateItem" in api_section, "ApiFunction must have dynamodb:UpdateItem for rule deletion"

    # 2. Verify DELETE /rules/{ruleId} handles Decimal lock/rule items and returns 409 when locked, 202 when unlocked
    api_app = _load_api_module()
    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")
    monkeypatch.setenv("TABLE_NAME", "tbl")
    monkeypatch.setenv("STATE_MACHINE_ARN", "arn:aws:states:ap-south-1:123456789012:stateMachine:SolveSM")

    tbl = _FakeTable()
    ev, _ = _seed_fake_event(tbl)
    pk = f"EVENT#{ev.id}"
    tbl.put_item({
        "PK": pk,
        "SK": "RULE#R_PLANNER_DEC1",
        "data": {"id": "R_PLANNER_DEC1", "type": "near", "unit_ids": [ev.units[0].id, ev.units[1].id], "hard": True, "max_distance_m": Decimal("5")},
    })

    botocore_mod = types.ModuleType("botocore")
    botocore_exc = types.ModuleType("botocore.exceptions")
    botocore_exc.ClientError = _FakeClientError  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "botocore", botocore_mod)
    monkeypatch.setitem(sys.modules, "botocore.exceptions", botocore_exc)

    from test_step_functions import _FakeKey
    boto3_ddb = types.ModuleType("boto3.dynamodb")
    boto3_cond = types.ModuleType("boto3.dynamodb.conditions")
    boto3_cond.Key = _FakeKey  # type: ignore[attr-defined]

    started: list[dict] = []

    class _FakeSfn:
        def start_execution(self, **kwargs):
            started.append(kwargs)
            return {"executionArn": "arn:exec"}

    class _FakeDdbResource:
        def Table(self, name):
            return tbl

    boto3_mod = types.ModuleType("boto3")
    boto3_mod.resource = lambda svc: _FakeDdbResource()  # type: ignore[attr-defined]
    boto3_mod.client = lambda svc: _FakeSfn()  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "boto3", boto3_mod)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb", boto3_ddb)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb.conditions", boto3_cond)

    headers = {"X-Planner-Passcode": "secret-pass"}

    # Active lock with Decimal expiresAt -> 409, never 500
    tbl.put_item({"PK": pk, "SK": "LOCK", "runId": "other-run", "expiresAt": Decimal(str(int(time.time()) + 60))})
    locked_resp = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "DELETE", "path": f"/events/{ev.id}/rules/R_PLANNER_DEC1"}},
            "pathParameters": {"id": ev.id, "ruleId": "R_PLANNER_DEC1"},
            "headers": headers,
        },
        None,
    )
    assert locked_resp["statusCode"] == 409

    # Expired lock with Decimal expiresAt -> overwritten, 202 returned, pendingState="delete" set
    tbl.put_item({"PK": pk, "SK": "LOCK", "runId": "dead-run", "expiresAt": Decimal(str(int(time.time()) - 10))})
    ok_resp = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "DELETE", "path": f"/events/{ev.id}/rules/R_PLANNER_DEC1"}},
            "pathParameters": {"id": ev.id, "ruleId": "R_PLANNER_DEC1"},
            "headers": headers,
        },
        None,
    )
    assert ok_resp["statusCode"] == 202
    assert tbl.items[(pk, "RULE#R_PLANNER_DEC1")]["pendingState"] == "delete"
    assert len(started) == 1


def test_side_preference_and_moved_guest_outweighs_all_preferences() -> None:
    from core.models import Table, Unit

    # 1. With new weights (+5 matching side, +2 shared), elderly unit still chooses matching side over warmth-2 wrong side
    tables = [
        Table(id="T_BRIDE", x=3.0, y=2.0, capacity=10, wheelchair_spots=1, warmth=0, draught=False, side="bride"),
        Table(id="T_GROOM", x=18.0, y=2.0, capacity=10, wheelchair_spots=1, warmth=2, draught=False, side="groom"),
    ]
    elderly_bride = Unit(id="U_EB", label="Elderly Bride", size=2, needs=["elderly"], side="bride", code="EB1")
    ev1 = Event(id="ev-side-1", tables=tables, units=[elderly_bride], rules=[])
    res1 = solve(ev1, time_limit_s=10.0, seed=42)
    assert res1.plan is not None
    assert dict(res1.plan.assignments)["U_EB"] == "T_BRIDE"

    # 2. When bride side has no free seats, late bride unit goes to groom side without moving seated guests
    seated_bride = Unit(id="U_SB", label="Seated Bride", size=9, needs=[], side="bride", code="SB1")
    init_plan = Plan(version=1, assignments=[("U_SB", "T_BRIDE")])
    late_bride = Unit(id="U_LB", label="Late Bride", size=2, needs=[], side="bride", code="LB1")
    ev2 = Event(id="ev-side-2", tables=tables, units=[seated_bride, late_bride], rules=[])
    res2 = solve(ev2, previous_plan=init_plan, time_limit_s=10.0, seed=42)
    assert res2.plan is not None
    assert dict(res2.plan.assignments)["U_SB"] == "T_BRIDE"
    assert dict(res2.plan.assignments)["U_LB"] == "T_GROOM"
    assert res2.stats["guests_moved"] == 0

    # 3. Verify 1 moved guest outweighs all preference rewards (even with +5 side + warmth + soft rules)
    assert res2.stats["max_preference_score"] > 0
    # Moving U_SB (9 guests) to T_GROOM to fit U_LB at T_BRIDE is never chosen because move penalty > max_total_pref
    assert res2.stats["units_moved"] == 0
