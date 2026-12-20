# Shaadi Seating
Seating for a 400-guest winter wedding: rules in plain language, minimal moves on late
RSVPs, and table guidance at the door.

## Where AWS fits
Amplify (web), API Gateway, Lambda, Step Functions, DynamoDB, S3, SAM, Strands Agents and
Bedrock. Remove anything from this list that is not actually built.

## AI coding tools used
List them here (required by the rules), for example Antigravity and Claude Code.

## Run locally
`npm --prefix web run dev` (or `npm --prefix web run preview -- --host` for phone testing).

## Try it (signed-out sample mode)
Open `?guest=1&sample=1` (or `?guest=1` without `VITE_API_URL`) and enter one of the 5 bundled demo codes (no API calls):
- `DEMO2026` - playful caption, mid-hall left of aisle
- `DEMOMELA` - playful caption, large family right of aisle near entrance
- `DEMOBARAAT` - playful caption, small family near mandap
- `DEMOCALM` - calm caption, elderly family
- `DEMOWHEEL` - calm caption, wheelchair family (aisles-only path)

## Measured Evals (Summary)
See [EVALS.md](EVALS.md) for full tables and limits.
- **Correctness (60 local runs across ~105 / 400 / 800 guests, 20 seeds each):** `0` hard violations, `60/60` proven optimal (mean `0.039 s` / `0.666 s` / `6.020 s`); the 100-guest runs are slices of a witness plan and the 800-guest runs are two tiled copies of the 400-guest layout. The greedy baseline leaves families unplaced in `22/60` runs and averaged `1.09-11.56` violations on placed runs.
- **Minimal-move re-plans (20 seeds each on 400 guests):** `0` violations, `20/20` proven optimal, and `20/20` matched the zero-preference minimum for late families of 4 (`mean 0.40` guests), 6 (`mean 1.85` guests), and the forced-move demo (`mean 2.20` guests).
- **Deployed AWS (`event-hall-v2`, 2048 MB solver Lambda in `ap-south-1`):** over 3 warm runs each, wall-clock ranges were `4.637-7.475 s` (normal solve), `8.323-9.392 s` (add late family), and `7.900-11.716 s` (rule change `apart`); first run after idle (warm-up) was `17.042 s`.

## Submission checklist (by Sun 20 Dec, midnight IST)
- [ ] Public repo, history within the event dates
- [ ] YouTube video under 3 minutes, public or unlisted, opens signed out, shows AWS
- [ ] Writeup: problem, build, where AWS fits
- [ ] Credits and licences for anything you did not write
- [ ] Student verification complete
- [ ] One submission on the Winter Hacks form
