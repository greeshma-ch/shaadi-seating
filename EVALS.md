# Evals
Record measured values only. Targets are not results.

| Metric | How | Target | Measured |
|---|---|---|---|
| Hard violations | verifier, 20 seeds | 0 | |
| Solve time p95, 400 guests | deployed Lambda, 20 runs | < 20 s | |
| Guests moved, late family of 6 | 20 seeds, median | < 5% | |
| Preference score vs greedy | same seeds; greedy places largest unit first | higher | |
| Rule parsing exact match | 30 sentences below | >= 90% | |
| Scale | 100, 400, 800 guests | report | |

## Rule parser set
Write 30 sentences with expected JSON in data/rules_eval.jsonl: English and Hinglish,
all rule types, unknown names, ambiguous names (two "Sharma uncle"), non-rules, and
text that tries to override instructions. Ambiguous or unknown must ask, never guess.
