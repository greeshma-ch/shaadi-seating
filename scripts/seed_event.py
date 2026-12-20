"""Seed event-hall-v2 on a deployed Shaadi Seating backend and run an initial solve.

Reads the API URL from the CLI argument and the planner passcode from SHAADI_PASSCODE.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from data.generate import generate_aisle_event

EVENT_ID = "event-hall-v2"
TRANSIENT_HTTP_CODES = {429, 500, 502, 503, 504}


def _request_json(
    method: str,
    url: str,
    passcode: str,
    payload: dict[str, Any] | None = None,
    *,
    max_attempts: int = 5,
    base_delay_s: float = 1.0,
    urlopen_fn: Callable[..., Any] | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> tuple[int, dict[str, Any]]:
    open_url = urlopen_fn or urllib.request.urlopen
    do_sleep = sleep_fn or time.sleep
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"X-Planner-Passcode": passcode}
    if body is not None:
        headers["Content-Type"] = "application/json"

    last_err: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with open_url(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw) if raw else {}
            except Exception:
                parsed = {"error": raw or f"HTTP {err.code}"}
            if err.code in TRANSIENT_HTTP_CODES and attempt < max_attempts:
                delay = base_delay_s * (2 ** (attempt - 1))
                print(
                    f"Transient HTTP {err.code} on {method} {url}; retrying in {delay:.1f}s ({attempt}/{max_attempts})",
                    file=sys.stderr,
                )
                do_sleep(delay)
                continue
            return err.code, parsed
        except (urllib.error.URLError, OSError, TimeoutError, http.client.HTTPException) as err:
            last_err = err
            if attempt < max_attempts:
                delay = base_delay_s * (2 ** (attempt - 1))
                print(
                    f"Network error on {method} {url} ({type(err).__name__}); retrying in {delay:.1f}s ({attempt}/{max_attempts})",
                    file=sys.stderr,
                )
                do_sleep(delay)
                continue
            raise RuntimeError(
                f"Network failure after {max_attempts} attempts on {method} {url}: {type(err).__name__}"
            ) from last_err

    raise RuntimeError(f"Request failed after {max_attempts} attempts on {method} {url}")


def seed_and_solve(
    api_url: str,
    passcode: str,
    *,
    urlopen_fn: Callable[..., Any] | None = None,
    sleep_fn: Callable[[float], None] | None = None,
    poll_interval_s: float = 2.0,
    max_polls: int = 60,
) -> dict[str, Any]:
    do_sleep = sleep_fn or time.sleep
    base_url = api_url.strip().rstrip("/")
    if not base_url.startswith(("http://", "https://")):
        raise ValueError("API URL must start with http:// or https://")

    event, _ = generate_aisle_event(42, event_id=EVENT_ID)
    event_payload = event.to_dict()

    status_code, upload_res = _request_json(
        "POST",
        f"{base_url}/events/{EVENT_ID}/guests",
        passcode,
        event_payload,
        urlopen_fn=urlopen_fn,
        sleep_fn=sleep_fn,
    )
    if status_code != 200:
        raise RuntimeError(
            f"Upload failed (HTTP {status_code}): {upload_res.get('error', 'unknown error')}"
        )

    status_code, solve_res = _request_json(
        "POST",
        f"{base_url}/events/{EVENT_ID}/solve",
        passcode,
        {"seed": 42},
        urlopen_fn=urlopen_fn,
        sleep_fn=sleep_fn,
    )
    if status_code not in (200, 202) or not solve_res.get("runId"):
        raise RuntimeError(
            f"Start solve failed (HTTP {status_code}): {solve_res.get('error', 'missing runId')}"
        )

    run_id = str(solve_res["runId"])
    for _ in range(max_polls):
        status_code, poll_res = _request_json(
            "GET",
            f"{base_url}/events/{EVENT_ID}/solve/{run_id}",
            passcode,
            urlopen_fn=urlopen_fn,
            sleep_fn=sleep_fn,
        )
        if status_code != 200:
            raise RuntimeError(
                f"Poll failed (HTTP {status_code}): {poll_res.get('error', 'unknown error')}"
            )
        exec_status = poll_res.get("executionStatus")
        if exec_status != "RUNNING":
            if exec_status != "SUCCEEDED" or poll_res.get("runStatus") != "saved":
                raise RuntimeError(
                    f"Solve did not save plan (executionStatus={exec_status}, runStatus={poll_res.get('runStatus')})"
                )
            return {
                "eventId": EVENT_ID,
                "uploaded": {
                    "tables": upload_res.get("tables"),
                    "units": upload_res.get("units"),
                    "rules": upload_res.get("rules"),
                },
                "runId": run_id,
                "executionStatus": exec_status,
                "runStatus": poll_res.get("runStatus"),
                "savedVersion": poll_res.get("savedVersion"),
                "stats": poll_res.get("stats"),
            }
        do_sleep(poll_interval_s)

    raise RuntimeError(f"Solve timed out waiting for runId={run_id}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Seed event-hall-v2 into a deployed Shaadi Seating backend and run an initial solve."
    )
    parser.add_argument(
        "api_url",
        help="Deployed HTTP API base URL (e.g. https://xxxx.execute-api.ap-south-1.amazonaws.com)",
    )
    args = parser.parse_args(argv)

    passcode = os.environ.get("SHAADI_PASSCODE", "").strip()
    if not passcode:
        print(
            "Error: SHAADI_PASSCODE environment variable is required and must be non-empty.",
            file=sys.stderr,
        )
        return 1

    try:
        summary = seed_and_solve(args.api_url, passcode)
    except Exception as err:
        print(f"Error: {err}", file=sys.stderr)
        return 1

    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
