from __future__ import annotations

import io
import json
import urllib.error
from typing import Any

import pytest

from scripts import seed_event


class _FakeResponse:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status = status
        self._raw = json.dumps(body).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeResponse:
        return self

    def __exit__(self, *_args: object) -> None:
        return None


def test_seed_event_requires_env_passcode_and_rejects_flag(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.delenv("SHAADI_PASSCODE", raising=False)
    rc = seed_event.main(["https://example.execute-api.ap-south-1.amazonaws.com"])
    assert rc == 1
    captured = capsys.readouterr()
    assert "SHAADI_PASSCODE" in captured.err

    with pytest.raises(SystemExit):
        seed_event.main(["https://example.execute-api.ap-south-1.amazonaws.com", "--passcode", "secret"])


def test_seed_event_happy_path_retries_and_never_leaks_secrets(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    passcode = "SUPER_SECRET_PASSCODE_VALUE_999"
    monkeypatch.setenv("SHAADI_PASSCODE", passcode)

    seen_calls: list[tuple[str, str, dict[str, str], dict[str, Any] | None]] = []
    poll_count = 0
    sleep_calls: list[float] = []
    uploaded_unit_codes: list[str] = []

    def fake_urlopen(req: Any, timeout: float = 30) -> _FakeResponse:
        nonlocal poll_count
        method = req.get_method()
        url = req.full_url
        headers = {k.lower(): v for k, v in req.header_items()}
        body = json.loads(req.data.decode("utf-8")) if req.data else None
        seen_calls.append((method, url, headers, body))

        if len(seen_calls) == 1:
            raise urllib.error.URLError("transient dns blip")

        if url.endswith("/events/event-hall-v2/guests"):
            assert body is not None
            assert len(body["tables"]) == 44
            assert len(body["units"]) == 120
            assert len(body["rules"]) == 20
            uploaded_unit_codes.extend(str(u.get("code", "")) for u in body["units"] if u.get("code"))
            return _FakeResponse(200, {"eventId": "event-hall-v2", "tables": 44, "units": 120, "rules": 20})

        if url.endswith("/events/event-hall-v2/solve"):
            return _FakeResponse(202, {"runId": "run-123"})

        if url.endswith("/events/event-hall-v2/solve/run-123"):
            poll_count += 1
            if poll_count == 1:
                return _FakeResponse(200, {"executionStatus": "RUNNING"})
            return _FakeResponse(
                200,
                {
                    "executionStatus": "SUCCEEDED",
                    "runStatus": "saved",
                    "savedVersion": 1,
                    "stats": {"solve_time_s": 0.65, "status": "optimal"},
                },
            )

        raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr(seed_event.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(seed_event.time, "sleep", lambda s: sleep_calls.append(s))

    rc = seed_event.main(["https://example.execute-api.ap-south-1.amazonaws.com/"])
    assert rc == 0
    captured = capsys.readouterr()

    assert len(sleep_calls) >= 2  # 1 retry backoff + 1 poll wait
    assert all(c[2].get("x-planner-passcode") == passcode for c in seen_calls)
    assert passcode not in captured.out and passcode not in captured.err
    for code in uploaded_unit_codes:
        assert code not in captured.out and code not in captured.err

    summary = json.loads(captured.out)
    assert summary["eventId"] == "event-hall-v2"
    assert summary["savedVersion"] == 1
    assert summary["runStatus"] == "saved"


def test_seed_event_fails_loudly_on_401_and_never_prints_passcode(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    passcode = "WRONG_PASSCODE_ABC"
    monkeypatch.setenv("SHAADI_PASSCODE", passcode)

    def fake_urlopen(req: Any, timeout: float = 30) -> _FakeResponse:
        raise urllib.error.HTTPError(
            req.full_url,
            401,
            "Unauthorized",
            hdrs={},  # type: ignore[arg-type]
            fp=io.BytesIO(b'{"error":"Unauthorized"}'),
        )

    monkeypatch.setattr(seed_event.urllib.request, "urlopen", fake_urlopen)
    rc = seed_event.main(["https://example.execute-api.ap-south-1.amazonaws.com"])
    assert rc == 1
    captured = capsys.readouterr()
    assert "401" in captured.err
    assert passcode not in captured.out and passcode not in captured.err
