import json
from dataclasses import replace
from pathlib import Path

import app as api_app
from core.models import Event, Plan, Table, Unit
from core.verifier import verify_plan
from data.generate import generate_event
from solver.handler import lambda_handler as solver_handler
from tests.test_step_functions import _install_fake_boto3, _load_module

_REPO_ROOT = Path(__file__).resolve().parent.parent


def test_add_and_delete_late_unit_validation_and_idempotency(monkeypatch) -> None:
    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")
    monkeypatch.setenv("TABLE_NAME", "tbl")
    store: dict = {}
    _install_fake_boto3(monkeypatch, store)

    # Missing passcode -> 401
    unauth = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "POST", "path": "/events/ev1/units"}},
            "pathParameters": {"id": "ev1"},
            "body": json.dumps({"label": "Late", "size": 4}),
        },
        None,
    )
    assert unauth["statusCode"] == 401

    headers = {"X-Planner-Passcode": "secret-pass"}

    # Invalid labels & needs -> 400
    for bad_body in [
        {"label": "   ", "size": 4},
        {"label": "A" * 41, "size": 4},
        {"label": "Valid", "size": 4, "needs": ["unknown_need"]},
        {"label": "Valid", "size": 0},
    ]:
        bad = api_app.lambda_handler(
            {
                "requestContext": {"http": {"method": "POST", "path": "/events/ev1/units"}},
                "pathParameters": {"id": "ev1"},
                "headers": headers,
                "body": json.dumps(bad_body),
            },
            None,
        )
        assert bad["statusCode"] == 400

    # Idempotent requestId: 201 then 200, only one unit created, no guest code returned
    payload = {"label": "  Mehta Late  ", "size": 6, "needs": ["elderly"], "requestId": "req-123"}
    r1 = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "POST", "path": "/events/ev1/units"}},
            "pathParameters": {"id": "ev1"},
            "headers": headers,
            "body": json.dumps(payload),
        },
        None,
    )
    assert r1["statusCode"] == 201
    u1 = json.loads(r1["body"])["unit"]
    assert u1["label"] == "Mehta Late"
    assert u1["status"] == "expected"
    assert "code" not in u1

    r2 = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "POST", "path": "/events/ev1/units"}},
            "pathParameters": {"id": "ev1"},
            "headers": headers,
            "body": json.dumps(payload),
        },
        None,
    )
    assert r2["statusCode"] == 200
    assert json.loads(r2["body"])["unit"]["id"] == u1["id"]

    # Regular unit cannot be deleted
    bad_del = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "DELETE", "path": "/events/ev1/units/U001"}},
            "pathParameters": {"id": "ev1", "unitId": "U001"},
            "headers": headers,
        },
        None,
    )
    assert bad_del["statusCode"] == 400

    # Late unit can be deleted without touching any PLAN#
    store[("EVENT#ev1", "PLAN#000001")] = {"PK": "EVENT#ev1", "SK": "PLAN#000001", "version": 1, "data": {}}
    ok_del = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "DELETE", "path": f"/events/ev1/units/{u1['id']}"}},
            "pathParameters": {"id": "ev1", "unitId": u1["id"]},
            "headers": headers,
        },
        None,
    )
    assert ok_del["statusCode"] == 200
    assert ("EVENT#ev1", f"UNIT#{u1['id']}") not in store
    assert ("EVENT#ev1", "PLAN#000001") in store


def test_demo_fill_and_removal(monkeypatch) -> None:
    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")
    monkeypatch.setenv("TABLE_NAME", "tbl")
    store: dict = {}
    _install_fake_boto3(monkeypatch, store)
    headers = {"X-Planner-Passcode": "secret-pass"}

    ev, plan = generate_event(42)
    pk = f"EVENT#{ev.id}"
    for t in ev.tables:
        store[(pk, f"TABLE#{t.id}")] = {"PK": pk, "SK": f"TABLE#{t.id}", "data": t.to_dict()}
    for u in ev.units:
        store[(pk, f"UNIT#{u.id}")] = {"PK": pk, "SK": f"UNIT#{u.id}", "data": u.to_dict()}
    store[(pk, "PLAN#000001")] = {"PK": pk, "SK": "PLAN#000001", "version": 1, "data": plan.to_dict()}

    fill_resp = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "POST", "path": f"/events/{ev.id}/demo-fill"}},
            "pathParameters": {"id": ev.id},
            "headers": headers,
        },
        None,
    )
    assert fill_resp.statusCode if hasattr(fill_resp, "statusCode") else fill_resp["statusCode"] == 200
    added = json.loads(fill_resp["body"])["added"]
    assert len(added) >= 1
    assert all(u["id"].startswith("U_FILL_") for u in added)

    rem_resp = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "DELETE", "path": f"/events/{ev.id}/demo-fill"}},
            "pathParameters": {"id": ev.id},
            "headers": headers,
        },
        None,
    )
    assert rem_resp["statusCode"] == 200
    assert not any(sk.startswith("UNIT#U_FILL_") for (_, sk) in store)


def test_late_family_forces_moves_while_arrived_unit_stays_put(monkeypatch) -> None:
    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")
    monkeypatch.setenv("TABLE_NAME", "tbl")
    store: dict = {}
    _install_fake_boto3(monkeypatch, store)

    verify_mod = _load_module("verify_late", _REPO_ROOT / "backend" / "functions" / "verify" / "app.py")
    save_mod = _load_module("save_late", _REPO_ROOT / "backend" / "functions" / "save" / "app.py")

    tables = [
        Table(id="T1", x=0.0, y=0.0, capacity=10, wheelchair_spots=1, warmth=1, draught=False, side="shared"),
        Table(id="T2", x=4.0, y=0.0, capacity=10, wheelchair_spots=1, warmth=1, draught=False, side="shared"),
        Table(id="T3", x=8.0, y=0.0, capacity=10, wheelchair_spots=1, warmth=1, draught=False, side="shared"),
    ]
    # T1 has arrived U1 (4) + expected U2 (2) + expected U3 (2) -> 8 used, 2 free
    # T2 has expected U4 (5) + expected U5 (3) -> 8 used, 2 free
    # T3 has expected U6 (5) + expected U7 (4) -> 9 used, 1 free
    # No table has 6 free seats; adding late family of 6 forces moving U2 & U3 (4 guests) to T2/T3?
    # Actually U2 (2) -> T2 (8+2=10), U3 (2) needs 2 free, so let T3 have 8 used (5+3) -> U3 (2) -> T3 (8+2=10), freeing 6 on T1!
    units = [
        Unit(id="U1", label="Arrived Family", size=4, status="arrived", code="ARR001"),
        Unit(id="U2", label="Expected Two A", size=2, status="expected", code="EXP002"),
        Unit(id="U3", label="Expected Two B", size=2, status="expected", code="EXP003"),
        Unit(id="U4", label="Expected Five A", size=5, status="expected", code="EXP004"),
        Unit(id="U5", label="Expected Three A", size=3, status="expected", code="EXP005"),
        Unit(id="U6", label="Expected Five B", size=5, status="expected", code="EXP006"),
        Unit(id="U7", label="Expected Three B", size=3, status="expected", code="EXP007"),
    ]
    init_plan = Plan(
        version=1,
        assignments=[
            ("U1", "T1"), ("U2", "T1"), ("U3", "T1"),
            ("U4", "T2"), ("U5", "T2"),
            ("U6", "T3"), ("U7", "T3"),
        ],
    )
    pk = "EVENT#ev-late"
    for t in tables:
        store[(pk, f"TABLE#{t.id}")] = {"PK": pk, "SK": f"TABLE#{t.id}", "data": t.to_dict()}
    for u in units:
        store[(pk, f"UNIT#{u.id}")] = {"PK": pk, "SK": f"UNIT#{u.id}", "data": u.to_dict()}
    store[(pk, "PLAN#000001")] = {"PK": pk, "SK": "PLAN#000001", "version": 1, "data": init_plan.to_dict()}

    # Add late family of 6 via API route
    add_resp = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "POST", "path": "/events/ev-late/units"}},
            "pathParameters": {"id": "ev-late"},
            "headers": {"X-Planner-Passcode": "secret-pass"},
            "body": json.dumps({"label": "Late Six", "size": 6, "needs": [], "requestId": "late6"}),
        },
        None,
    )
    assert add_resp["statusCode"] == 201
    late_unit = Unit.from_dict(json.loads(add_resp["body"])["unit"])

    # Solve -> Verify -> Save
    solve_out = solver_handler({"eventId": "ev-late", "runId": "run-late"}, None)
    assert solve_out["status"] == "optimal"

    ver_out = verify_mod.lambda_handler({"eventId": "ev-late", "runId": "run-late", "status": "optimal"}, None)
    assert ver_out["valid"] is True

    save_out = save_mod.lambda_handler({"eventId": "ev-late", "runId": "run-late"}, None)
    assert save_out["status"] == "saved"
    assert save_out["version"] == 2
    assert save_out["guestsMoved"] == 4
    moved_ids = {m["unitId"] for m in save_out["movedDetails"]}
    assert "U1" not in moved_ids
    assert late_unit.id not in moved_ids
    assert all(m["fromTable"] != m["toTable"] for m in save_out["movedDetails"])
    assert any(a["unitId"] == late_unit.id for a in save_out["addedUnits"])

    saved_plan = Plan.from_dict(store[(pk, "PLAN#000002")]["data"])
    assert dict(saved_plan.assignments)["U1"] == "T1"
    full_ev = Event(id="ev-late", tables=tables, units=[*units, late_unit], rules=[])
    assert verify_plan(full_ev, saved_plan, previous_plan=init_plan) == []
