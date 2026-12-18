import json

import app as api_app
from core.models import Event, Plan
from core.verifier import verify_plan
from data.generate import generate_event
from solver.handler import lambda_handler as solver_handler


def test_planner_routes_reject_missing_or_wrong_passcode(monkeypatch) -> None:
    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")

    for method, path in [("POST", "/events/ev1/guests"), ("GET", "/events/ev1/plan")]:
        missing_resp = api_app.lambda_handler(
            {"requestContext": {"http": {"method": method, "path": path}}, "pathParameters": {"id": "ev1"}},
            None,
        )
        assert missing_resp["statusCode"] == 401

        wrong_resp = api_app.lambda_handler(
            {
                "requestContext": {"http": {"method": method, "path": path}},
                "pathParameters": {"id": "ev1"},
                "headers": {"X-Planner-Passcode": "wrong"},
            },
            None,
        )
        assert wrong_resp["statusCode"] == 401


def test_health_route_does_not_require_passcode() -> None:
    resp = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "GET", "path": "/health"}}},
        None,
    )
    assert resp["statusCode"] == 200
    assert json.loads(resp["body"]) == {"status": "ok"}


def test_solver_lambda_handler_solves_sample_event() -> None:
    event, _ = generate_event(42)
    out = solver_handler({"event": event.to_dict(), "seed": 42}, None)
    assert out["status"] in ("optimal", "feasible")
    assert out["plan"] is not None
    assert out["stats"]["num_workers"] >= 1
    plan = Plan.from_dict(out["plan"])
    assert verify_plan(event, plan) == []


def test_overview_route_requires_passcode_handles_missing_and_strips_codes(monkeypatch) -> None:
    from pathlib import Path
    from tests.test_step_functions import _install_fake_boto3

    monkeypatch.setattr(api_app, "_CACHED_PASSCODE", "secret-pass")
    monkeypatch.setenv("TABLE_NAME", "tbl")
    store: dict = {}
    _install_fake_boto3(monkeypatch, store)

    # Missing passcode -> 401
    unauth = api_app.lambda_handler(
        {"requestContext": {"http": {"method": "GET", "path": "/events/ev-miss/overview"}}, "pathParameters": {"id": "ev-miss"}},
        None,
    )
    assert unauth["statusCode"] == 401

    # Missing event -> 404 (not 500)
    missing = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "GET", "path": "/events/ev-miss/overview"}},
            "pathParameters": {"id": "ev-miss"},
            "headers": {"X-Planner-Passcode": "secret-pass"},
        },
        None,
    )
    assert missing["statusCode"] == 404

    # Populated event -> 200 and no guest codes
    ev, plan = generate_event(42)
    pk = f"EVENT#{ev.id}"
    for t in ev.tables:
        store[(pk, f"TABLE#{t.id}")] = {"PK": pk, "SK": f"TABLE#{t.id}", "data": t.to_dict()}
    for u in ev.units:
        store[(pk, f"UNIT#{u.id}")] = {"PK": pk, "SK": f"UNIT#{u.id}", "data": u.to_dict()}
    store[(pk, "PLAN#000001")] = {"PK": pk, "SK": "PLAN#000001", "version": 1, "data": plan.to_dict()}

    ok = api_app.lambda_handler(
        {
            "requestContext": {"http": {"method": "GET", "path": f"/events/{ev.id}/overview"}},
            "pathParameters": {"id": ev.id},
            "headers": {"X-Planner-Passcode": "secret-pass"},
        },
        None,
    )
    assert ok["statusCode"] == 200
    body = json.loads(ok["body"])
    assert len(body["tables"]) == 44
    assert len(body["units"]) == 120
    assert all("code" not in u for u in body["units"])

    # Bundled sample JSON has 44 tables, 400 guests, and no guest codes
    sample_path = Path(__file__).resolve().parent.parent / "web" / "src" / "data" / "sampleEvent.json"
    sample = json.loads(sample_path.read_text(encoding="utf-8"))
    assert len(sample["tables"]) == 44
    assert sum(u["size"] for u in sample["units"]) == 400
    assert all("code" not in u for u in sample["units"])
