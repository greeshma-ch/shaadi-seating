# Testing
Run `pytest` before every commit.

| Area | Must pass |
|---|---|
| Verifier | each hard rule has a pass and a fail case |
| Solver | 0 violations over 20 seeds |
| Re-plan | arrived units never move |
| Infeasible | no plan saved, clash reported |
| Capacity | full event and oversize family handled |
| Claims | 20 parallel claims on a table with 4 seats: seats claimed never exceed 4 |
| Check-in | same code twice counts once; bad code reveals nothing |
| Access | planner routes reject a missing passcode |
| Rules | unit IDs validated, contradictions & duplicates rejected, pending rules rolled back on infeasible/fail, lock returns 409 |
| End to end | upload, solve, check in, walk-in on the deployed URL |
