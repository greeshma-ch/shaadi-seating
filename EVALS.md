# Evals
Measured values only (targets are not results).
All solver evals are recorded with the current weights (`+5` matching side, `+2` shared table, `0` opposite side, `+2 * warmth` for elderly, `+3` soft `avoid_draught` / `near`, `+4` soft `fixed_table`, `+5` soft `together`, and `move_penalty = max_total_pref + 1`).

> **Generator note:** `data/generate.py` natively generates 400-guest, 44-table events only. For scaling evals, 100-guest events (`100–109` guests, mean `105.0`) were sliced from the witness plan of `generate_aisle_event`, and 800-guest events (`88` tables, `800` guests) were tiled from two `generate_aisle_event` instances (`+25 m` x-offset).

## 1. Local Solver Scaling (20 seeds, `0..19`)

| Guests | Solve time mean | Solve time p95 | Solve time max | Violations (verifier) | Proven optimal | Preference score mean |
|---|---:|---:|---:|---:|---:|---:|
| ~105 (`100..109`) | 0.039 s | 0.047 s | 0.140 s | 0 | 20 / 20 | 110.5 |
| 400 (`event-hall-v2`) | 0.666 s | 0.765 s | 0.766 s | 0 | 20 / 20 | 476.0 |
| 800 (2× tiled) | 6.020 s | 8.266 s | 8.672 s | 0 | 20 / 20 | 957.4 |

## 2. Greedy Baseline Comparison (same 20 seeds)

| Guests | Greedy unplaced runs | Greedy violations (mean / total on placed) | Greedy pref mean | CP-SAT violations | CP-SAT pref mean |
|---|---:|---:|---:|---:|---:|
| ~105 | 9 / 20 | 1.09 / 12 | 53.2 | 0 | 110.5 |
| 400 | 9 / 20 | 5.64 / 62 | 241.8 | 0 | 476.0 |
| 800 | 4 / 20 | 11.56 / 185 | 476.1 | 0 | 957.4 |

## 3. Late-Family Re-Plans (20 seeds, `0..19`)

| Scenario | Violations | Proven optimal | Matched zero-pref min | Guests moved mean | Guests moved max | Zero-pref min mean |
|---|---:|---:|---:|---:|---:|---:|
| Late family of 4 (`event-hall-v2`) | 0 | 20 / 20 | 20 / 20 | 0.40 | 2 | 0.40 |
| Late family of 6 (`event-hall-v2`) | 0 | 20 / 20 | 20 / 20 | 1.85 | 4 | 1.85 |
| Forced-move demo (`size=6`) | 0 | 20 / 20 | 20 / 20 | 2.20 | 3 (min 1) | 2.20 |

## 4. Deployed End-to-End (`event-hall-v2`, 2048 MB Solver Lambda in `ap-south-1`)

| Operation | Runs | Wall-clock times (s) | Wall mean / max | Solver `solve_time_s` mean |
|---|---:|---|---:|---:|
| Cold / warm-up solve | 1 | `17.042` | 17.042 s / 17.042 s | 0.7002 s |
| Normal solve (warm) | 3 | `4.637`, `6.690`, `7.475` | 6.267 s / 7.475 s | 0.625 s |
| Add late family (warm) | 3 | `8.510`, `8.323`, `9.392` | 8.742 s / 9.392 s | 0.756 s |
| Rule change `apart` (warm) | 3 | `7.900`, `9.142`, `11.716` | 9.586 s / 11.716 s | 0.838 s |

Cleanup after runs verified `120` families, `400` guests, `plan_version = 46`, and `0` leftover `U_LATE_`, `U_FILL_`, or `R_PLANNER_` items.

## Limits
- **Units are families, not individuals:** the solver places whole family units together at one table; separating two people in the same family requires splitting the unit first.
- **Synthetic data:** all guest counts, needs, and rules are generated synthetically by `data/generate.py`.
- **Environment-dependent timings:** deployed wall-clock times depend on the caller's network and the 2048 MB solver Lambda + Step Functions workflow in `ap-south-1`.
- **Cross-plan move counts:** move counts from different starting plans (e.g. different preference weights) are not directly comparable because each starting plan leaves a different free-seat distribution.

## Rule parser set
Write 30 sentences with expected JSON in `data/rules_eval.jsonl`: English and Hinglish, all rule types, unknown names, ambiguous names (two "Sharma uncle"), non-rules, and text that tries to override instructions. Ambiguous or unknown must ask, never guess.
