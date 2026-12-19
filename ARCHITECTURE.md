# Architecture

## Flow
```mermaid
flowchart LR
  U[React on Amplify] --> A[API Gateway] --> L[API Lambda]
  L --> D[(DynamoDB)]
  L --> S3[(S3 CSV)]
  L --> B[Strands + Bedrock: rule parser]
  L --> SF[Step Functions]
  SF --> V[Validate] --> O[Solve: CP-SAT] --> C[Verify] --> P[Save plan]
  O -- infeasible --> E[Explain clash]
```

## Repo layout
    web/src/{planner,guest,usher,map}
    backend/template.yaml
    backend/functions/{api,validate,solve,verify,save,explain,parse_rules}
    backend/core/{models.py,verifier.py}
    backend/solver/{model.py,Dockerfile}
    data/{generate.py,samples/}

## Data
- Table: id, label (optional display label, e.g. `A1`–`D11` for `event-hall-v2`), x, y (metres), capacity, wheelchairSpots, warmth 0-2, draught, side
- Unit: id, label, size, needs [wheelchair, elderly], side, code, status [expected, arrived]
- A family larger than a table is split into units with a "together" preference.
- Rule: id, type [apart, together, avoid_draught, fixed_table, near], unit ids, hard, table_id (for fixed_table), max_distance_m (for near), note (optional, <= 80 chars, plain text)
- Plan: version, assignments [[unitId, tableId], ...], moved[], stats

DynamoDB single table: PK `EVENT#<id>`; SK `TABLE#`, `UNIT#`, `RULE#`, `PLAN#<version>`, `RUN#<runId>`, `LOCK`, `OCC#<tableId>`, `META`.
- Rules added or deleted via planner endpoints are written with `pendingState` (`add` or `delete`), `pendingRunId`, and `pendingAt`. `Save` finalises them; `Explain` (infeasible, timeout, failed) and stale `Save` roll them back; runs clean up pending rules older than 5 minutes.
- Mutations (`solve`, `units`, `rules`, `demo-fill`) acquire `SK = LOCK` conditionally (90 s TTL) and return HTTP `409` if held.

## Hall Layout & Fixtures
- 44 tables in 4 columns × 11 rows: left of the aisle (`x = 3, 7`, columns `A`, `B`), 3 m central Bride's aisle (`x = 9..12`), right of the aisle (`x = 14, 18`, columns `C`, `D`), rows `1`–`11` from mandap to entrance, cross aisle (`y = 20..22`), side aisles (`x = -1.2..0.4`, `x = 19.6..21.2`). Shared tables (`T06`, `T17` on the left; `T28`, `T39` on the right) sit in both halves.
- Venue fixtures (mandap, entrance doors, wall heaters, aisle runners) live in `web/src/map/venueFixtures.ts`, shared by both the 2D SVG map and the 3D hall scene.

## Solver
- Variable x[unit, table] is boolean; each unit gets exactly one table.
- Hard: capacity, wheelchair spots, apart, fixed table, elderly not in draught.
- Soft (weighted): warmth for elderly (`+2 * warmth`, max `+4`), side preference (`+5` matching side for non-shared units, `+2` shared table, `0` opposite side), together (`+5`), near, avoid draught (`+3`), fixed table (`+4`).
- Re-plan: penalty per moved guest (`max_total_pref + 1`, so 1 moved guest always outweighs all preference rewards), previous plan as solver hint, arrived units fixed.
- Time limit 15 s. Return FEASIBLE results and report that they are not proven optimal.
- Infeasible: re-run with assumption literals on hard rules, single worker, and report the
  conflicting set. It may not be the smallest set.

## API
| Method | Path | Who |
|---|---|---|
| POST | /events/{id}/guests | planner |
| POST | /events/{id}/units | planner (requires `side`: `bride`, `groom`, or `either` -> `shared`) |
| DELETE | /events/{id}/units/{unitId} | planner (also deletes rules mentioning unit) |
| POST | /events/{id}/rules | planner (pending rule + solve, server rollback) |
| DELETE | /events/{id}/rules/{ruleId} | planner (pending delete + solve, server rollback) |
| POST | /events/{id}/rules:parse | planner |
| PUT | /events/{id}/rules | planner |
| POST | /events/{id}/solve -> {executionId} | planner |
| GET | /events/{id}/plan | planner, usher |
| GET | /events/{id}/codes | planner (`Cache-Control: no-store`; returns label, size, code) |
| POST | /events/{id}/codes:rotate | planner (replaces all unit codes with random 8-char codes) |
| POST | /events/{id}/arrivals:reset | planner (resets all arrived units back to expected) |
| POST | /events/{id}/checkin {code} | guest, public, idempotent (route-wide throttle 5 burst / 2 rps, not per person) |
| GET | /events/{id}/occupancy | usher, polled every 5 s |
| POST | /events/{id}/walkins {size, needs} | usher |

## Occupancy
`used` per table = arrived + held. Claim n seats with condition `used <= capacity - n`
(compute the right side before the call).

## Guest path
A* on a grid built from the floor plan, run in the browser. Wheelchair mode blocks steps.
No live indoor location.

## Access
Guest codes are random, not sequential. Planner and usher routes need a passcode header,
typed by the user and stored server side as a secret, never bundled in the frontend.
