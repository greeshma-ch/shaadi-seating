import json

from app import lambda_handler


def test_health_returns_ok() -> None:
    response = lambda_handler({}, None)
    assert response["statusCode"] == 200
    assert json.loads(response["body"]) == {"status": "ok"}
