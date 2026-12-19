import importlib.util
import json
import sys
import types
from pathlib import Path

import app as api_app
from data.generate import generate_event

_REPO_ROOT = Path(__file__).resolve().parent.parent


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _FakeClientError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.response = {"Error": {"Code": code}}


class _FakeKeyCond:
    def __init__(self, attr: str, op: str, val: str) -> None:
        self.attr = attr
        self.op = op
        self.val = val

    def __and__(self, other):
        return _FakeAndCond(self, other)


class _FakeAndCond:
    def __init__(self, left, right) -> None:
        self.left = left
        self.right = right


class _FakeKey:
    def __init__(self, name: str) -> None:
        self.name = name

    def eq(self, val: str) -> _FakeKeyCond:
        return _FakeKeyCond(self.name, "eq", val)

    def begins_with(self, val: str) -> _FakeKeyCond:
        return _FakeKeyCond(self.name, "begins_with", val)


class _FakeTable:
    def __init__(self, store: dict[tuple[str, str], dict]) -> None:
        self.store = store

    def get_item(self, Key: dict) -> dict:
        key = (Key["PK"], Key["SK"])
        if key in self.store:
            return {"Item": self.store[key]}
        return {}

    def put_item(
        self,
        Item: dict,
        ConditionExpression: str | None = None,
        ExpressionAttributeValues: dict | None = None,
        **kwargs,
    ) -> dict:
        key = (Item["PK"], Item["SK"])
        if ConditionExpression and key in self.store:
            if "expiresAt < :now" in ConditionExpression and ExpressionAttributeValues:
                if int(self.store[key].get("expiresAt", 0)) >= int(ExpressionAttributeValues[":now"]):
                    raise _FakeClientError("ConditionalCheckFailedException")
            else:
                raise _FakeClientError("ConditionalCheckFailedException")
        self.store[key] = Item
        return {}

    def delete_item(
        self,
        Key: dict,
        ConditionExpression: str | None = None,
        ExpressionAttributeValues: dict | None = None,
        **kwargs,
    ) -> dict:
        key = (Key["PK"], Key["SK"])
        if ConditionExpression:
            if "attribute_exists(PK)" in ConditionExpression and key not in self.store:
                raise _FakeClientError("ConditionalCheckFailedException")
            if "runId = :r" in ConditionExpression and ExpressionAttributeValues:
                existing = self.store.get(key)
                if existing is not None and existing.get("runId") != ExpressionAttributeValues[":r"]:
                    raise _FakeClientError("ConditionalCheckFailedException")
        self.store.pop(key, None)
        return {}

    def batch_writer(self):
        table = self

        class _Batch:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def put_item(self, Item: dict):
                table.put_item(Item=Item)

            def delete_item(self, Key: dict):
                table.delete_item(Key=Key)

        return _Batch()

    def update_item(self, Key: dict, UpdateExpression: str, ExpressionAttributeValues: dict, **kwargs) -> dict:
        key = (Key["PK"], Key["SK"])
        item = self.store.setdefault(key, {"PK": key[0], "SK": key[1]})
        if ":s" in ExpressionAttributeValues:
            item["status"] = ExpressionAttributeValues[":s"]
        if ":sv" in ExpressionAttributeValues:
            item["savedVersion"] = ExpressionAttributeValues[":sv"]
        if ":v" in ExpressionAttributeValues:
            item["valid"] = ExpressionAttributeValues[":v"]
        if ":viol" in ExpressionAttributeValues:
            item["violations"] = ExpressionAttributeValues[":viol"]
        if ":e" in ExpressionAttributeValues:
            item["error"] = ExpressionAttributeValues[":e"]
        return {}

    def query(self, KeyConditionExpression, ScanIndexForward: bool = True, Limit: int | None = None, **kwargs) -> dict:
        pk = KeyConditionExpression.val if isinstance(KeyConditionExpression, _FakeKeyCond) else KeyConditionExpression.left.val
        prefix = None
        if isinstance(KeyConditionExpression, _FakeAndCond):
            prefix = KeyConditionExpression.right.val
        items = [
            v for (k_pk, k_sk), v in self.store.items()
            if k_pk == pk and (prefix is None or k_sk.startswith(prefix))
        ]
        items.sort(key=lambda it: it["SK"], reverse=not ScanIndexForward)
        if Limit is not None:
            items = items[:Limit]
        return {"Items": items, "Count": len(items)}


def _install_fake_boto3(monkeypatch, store: dict, sfn_executions: dict | None = None) -> None:
    boto3_mod = types.ModuleType("boto3")
    ddb_mod = types.ModuleType("boto3.dynamodb")
    cond_mod = types.ModuleType("boto3.dynamodb.conditions")
    cond_mod.Key = _FakeKey
    botocore_mod = types.ModuleType("botocore")
    exc_mod = types.ModuleType("botocore.exceptions")
    exc_mod.ClientError = _FakeClientError

    class _FakeResource:
        def Table(self, name: str):
            return _FakeTable(store)

    class _FakeSFN:
        def start_execution(self, stateMachineArn: str, name: str, input: str) -> dict:
            if sfn_executions is not None:
                arn = stateMachineArn.replace(":stateMachine:", ":execution:", 1) + f":{name}"
                sfn_executions[arn] = {"status": "RUNNING", "input": input}
            return {"executionArn": name}

        def describe_execution(self, executionArn: str) -> dict:
            if sfn_executions is None or executionArn not in sfn_executions:
                raise _FakeClientError("ExecutionDoesNotExist")
            return sfn_executions[executionArn]

    boto3_mod.resource = lambda svc: _FakeResource()
    boto3_mod.client = lambda svc: _FakeSFN()

    monkeypatch.setitem(sys.modules, "boto3", boto3_mod)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb", ddb_mod)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb.conditions", cond_mod)
    monkeypatch.setitem(sys.modules, "botocore", botocore_mod)
    monkeypatch.setitem(sys.modules, "botocore.exceptions", exc_mod)


def test_core_layer_is_in_sync_with_backend_core() -> None:
    core_dir = _REPO_ROOT / "backend" / "core"
    layer_dir = _REPO_ROOT / "backend" / "layers" / "core" / "python" / "core"
    for fname in ("__init__.py", "ddb.py", "models.py", "verifier.py"):
        assert (layer_dir / fname).read_text(encoding="utf-8") == (core_dir / fname).read_text(encoding="utf-8")


def test_state_machine_asl_has_retry_and_catch_on_all_tasks() -> None:
    asl = json.loads((_REPO_ROOT / "backend" / "statemachine" / "solve.asl.json").read_text(encoding="utf-8"))
    choice = asl["States"]["CheckSolveStatus"]
    targets = {c.get("Next") for c in choice["Choices"]}
    assert targets == {"Verify", "Explain", "RecordTimeout"}

    for state_name in ("Validate", "Solve", "Verify", "Save", "Explain", "RecordTimeout"):
        st = asl["States"][state_name]
        assert st["Type"] == "Task"
        assert "Retry" in st
        for retry in st["Retry"]:
            assert "States.ALL" not in retry["ErrorEquals"]
        assert "Catch" in st
        assert any(c["Next"] == "RecordTaskFailed" and "States.ALL" in c["ErrorEquals"] for c in st["Catch"])

    assert asl["States"]["RecordTaskFailed"]["Next"] == "ExecutionFailed"
    assert asl["States"]["RecordVerificationFailed"]["Next"] == "ExecutionFailed"
    assert asl["States"]["ExecutionFailed"]["Type"] == "Fail"


def test_solve_api_routes_auth_and_cross_event_run_rejection(monkeypatch) -> None:
    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")
    monkeypatch.setenv("TABLE_NAME", "tbl")
    monkeypatch.setenv("STATE_MACHINE_ARN", "arn:aws:states:ap-south-1:123456789012:stateMachine:SolveSM")
    store: dict = {}
    sfn_execs: dict = {}
    _install_fake_boto3(monkeypatch, store, sfn_execs)

    # Missing passcode rejected
    unauth = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "POST", "path": "/events/ev1/solve"}}, "pathParameters": {"id": "ev1"}},
        None,
    )
    assert unauth["statusCode"] == 401

    # Start solve for ev1
    started = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "POST", "path": "/events/ev1/solve"}},
            "pathParameters": {"id": "ev1"},
            "headers": {"X-Planner-Passcode": "secret-pass"},
        },
        None,
    )
    assert started["statusCode"] == 202
    run_id = json.loads(started["body"])["runId"]

    # Poll with matching event succeeds
    ok_poll = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "GET", "path": f"/events/ev1/solve/{run_id}"}},
            "pathParameters": {"id": "ev1", "runId": run_id},
            "headers": {"X-Planner-Passcode": "secret-pass"},
        },
        None,
    )
    assert ok_poll["statusCode"] == 200

    # Poll with different eventId is rejected
    wrong_ev_poll = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "GET", "path": f"/events/ev2/solve/{run_id}"}},
            "pathParameters": {"id": "ev2", "runId": run_id},
            "headers": {"X-Planner-Passcode": "secret-pass"},
        },
        None,
    )
    assert wrong_ev_poll["statusCode"] == 404


def test_workflow_validate_verify_save_and_stale_branches(monkeypatch) -> None:
    monkeypatch.setenv("TABLE_NAME", "tbl")
    store: dict = {}
    _install_fake_boto3(monkeypatch, store)

    validate_mod = _load_module("validate_app", _REPO_ROOT / "backend" / "functions" / "validate" / "app.py")
    verify_mod = _load_module("verify_app", _REPO_ROOT / "backend" / "functions" / "verify" / "app.py")
    save_mod = _load_module("save_app", _REPO_ROOT / "backend" / "functions" / "save" / "app.py")
    explain_mod = _load_module("explain_app", _REPO_ROOT / "backend" / "functions" / "explain" / "app.py")

    event, witness = generate_event(42)
    pk = f"EVENT#{event.id}"
    for t in event.tables:
        store[(pk, f"TABLE#{t.id}")] = {"PK": pk, "SK": f"TABLE#{t.id}", "data": t.to_dict()}
    for u in event.units:
        store[(pk, f"UNIT#{u.id}")] = {"PK": pk, "SK": f"UNIT#{u.id}", "data": u.to_dict()}
    for r in event.rules:
        store[(pk, f"RULE#{r.id}")] = {"PK": pk, "SK": f"RULE#{r.id}", "data": r.to_dict()}

    # Validate passes
    v_out = validate_mod.lambda_handler({"eventId": event.id, "runId": "run-1"}, None)
    assert v_out["runId"] == "run-1"

    # Seed candidate plan in RUN#run-1, verify, save as version 1
    store[(pk, "RUN#run-1")] = {
        "PK": pk,
        "SK": "RUN#run-1",
        "basePlanVersion": 0,
        "plan": witness.to_dict(),
    }
    ver_out = verify_mod.lambda_handler({"eventId": event.id, "runId": "run-1", "status": "optimal"}, None)
    assert ver_out["valid"] is True

    save_out = save_mod.lambda_handler({"eventId": event.id, "runId": "run-1"}, None)
    assert save_out["status"] == "saved"
    assert save_out["version"] == 1
    assert (pk, "PLAN#000001") in store

    # Stale branch: another run with basePlanVersion=0 tries to save after version 1 exists
    store[(pk, "RUN#run-stale")] = {
        "PK": pk,
        "SK": "RUN#run-stale",
        "basePlanVersion": 0,
        "valid": True,
        "plan": witness.to_dict(),
    }
    stale_out = save_mod.lambda_handler({"eventId": event.id, "runId": "run-stale"}, None)
    assert stale_out["status"] == "stale"
    assert store[(pk, "RUN#run-stale")]["status"] == "stale"

    # Explain branches: infeasible, timeout, failed
    store[(pk, "RUN#run-inf")] = {"PK": pk, "SK": "RUN#run-inf", "conflicts": ["R_APT"]}
    assert explain_mod.lambda_handler({"eventId": event.id, "runId": "run-inf", "mode": "infeasible"}, None)["conflicts"] == ["R_APT"]
    assert explain_mod.lambda_handler({"eventId": event.id, "runId": "run-to", "mode": "timeout"}, None)["status"] == "timeout"
    assert explain_mod.lambda_handler({"eventId": event.id, "runId": "run-err", "mode": "failed", "error": "boom"}, None)["status"] == "failed"


def test_dynamodb_decimal_responses_handled_by_save_and_api(monkeypatch) -> None:
    from decimal import Decimal
    from core.ddb import from_ddb, to_ddb

    monkeypatch.setenv("TABLE_NAME", "tbl")
    monkeypatch.setenv("STATE_MACHINE_ARN", "arn:aws:states:ap-south-1:123456789012:stateMachine:SolveSM")
    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")

    store: dict = {}
    sfn_execs = {
        "arn:aws:states:ap-south-1:123456789012:execution:SolveSM:run-dec": {
            "status": "SUCCEEDED",
            "input": json.dumps({"eventId": "ev-dec", "runId": "run-dec"}),
        }
    }
    _install_fake_boto3(monkeypatch, store, sfn_execs)
    save_mod = _load_module("save_app_dec", _REPO_ROOT / "backend" / "functions" / "save" / "app.py")

    pk = "EVENT#ev-dec"
    store[(pk, "RUN#run-dec")] = {
        "PK": pk,
        "SK": "RUN#run-dec",
        "basePlanVersion": Decimal("0"),
        "valid": True,
        "status": "saved",
        "savedVersion": Decimal("1"),
        "stats": {"solve_time_s": Decimal("0.825"), "guests_moved": Decimal("0")},
        "plan": {
            "version": Decimal("1"),
            "assignments": [["U1", "T1"]],
            "moved": [],
            "stats": {"solve_time_s": Decimal("0.825"), "guests_moved": Decimal("0")},
        },
    }

    # Previously crashed with TypeError: Object of type Decimal is not JSON serializable
    save_out = save_mod.lambda_handler({"eventId": "ev-dec", "runId": "run-dec"}, None)
    assert save_out["status"] == "saved"
    assert save_out["version"] == 1
    saved_plan = store[(pk, "PLAN#000001")]["data"]
    assert isinstance(saved_plan["stats"]["solve_time_s"], Decimal)
    assert to_ddb({"x": 1.5})["x"] == Decimal("1.5")

    # API polling converts whole Decimals to int and fractional Decimals to float
    poll_resp = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "GET", "path": "/events/ev-dec/solve/run-dec"}},
            "pathParameters": {"id": "ev-dec", "runId": "run-dec"},
            "headers": {"X-Planner-Passcode": "secret-pass"},
        },
        None,
    )
    assert poll_resp["statusCode"] == 200
    body = json.loads(poll_resp["body"])
    assert body["savedVersion"] == 1 and type(body["savedVersion"]) is int
    assert body["stats"]["guests_moved"] == 0 and type(body["stats"]["guests_moved"]) is int
    assert body["stats"]["solve_time_s"] == 0.825
    assert from_ddb(Decimal("42")) == 42 and type(from_ddb(Decimal("42"))) is int
