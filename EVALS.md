# Evals
Record measured values only. Targets are not results.
All solver evals must be recorded with the current side-preference weights (`+5` matching side, `+2` shared table, `0` opposite side; `move_penalty = max_total_pref + 1`).

| Metric | How | Target | Measured |
|---|---|---|---|
| Hard violations | verifier, 20 seeds (`event-hall-v2`) | 0 | 0 |
| Solve time p95 / mean, 400 guests | local OR-Tools, 20 seeds (`event-hall-v2`) | < 20 s | mean 2.0 s, max 3.672 s |
| Guests moved, late family of 4 | 20 seeds (`event-hall-v2`), mean / max | < 5% | mean 0.55, max 2 |
| Elderly on wrong side | 20 seeds (`event-hall-v2`), total | 0 | 0 (down from 2 before `+5/+2`) |
| Preference score | 20 seeds (`event-hall-v2`), mean | higher | 476 (up from 241) |
| Rule parsing exact match | 30 sentences below | >= 90% | |
| Scale | 100, 400, 800 guests | report | |

## Rule parser set
Write 30 sentences with expected JSON in data/rules_eval.jsonl: English and Hinglish,
all rule types, unknown names, ambiguous names (two "Sharma uncle"), non-rules, and
text that tries to override instructions. Ambiguous or unknown must ask, never guess.
