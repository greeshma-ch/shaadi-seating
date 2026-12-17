import json


def lambda_handler(event: dict, context: object) -> dict:
    """Return service health status for GET /health."""
    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps({"status": "ok"}),
    }
