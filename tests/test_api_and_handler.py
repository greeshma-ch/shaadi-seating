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
