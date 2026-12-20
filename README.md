# Shaadi Seating

Shaadi Seating seats wedding families under hard rules, re-plans with the fewest guests moved when a late family arrives, and guides guests to their table.

## The problem and the user

- **The planner (the bride's cousin):** owns the seating sheet the night before a 400-guest, 44-table wedding, juggling families that must sit apart or together, elderly guests who cannot sit in a draught, wheelchair spots, and last-minute RSVPs without reshuffling the whole hall.
- **The guest at the door:** arrives—sometimes late—needs to check in with an invitation code, and wants clear directions and a walking path to their table without seeing other guests' details.

## What it does

- **Constraint solver & independent verifier:** uses OR-Tools CP-SAT (`backend/solver/model.py`) to assign family units under hard rules first, then minimize moved guests (never moving `arrived` units), then maximize soft preferences. Every plan is checked by an independent verifier (`backend/core/verifier.py`, which never imports solver code) before saving.
- **Late family with fewest guests moved:** adds a late family, runs the solver, computes moved families on the server by guest count (comparing plan version `N+1` with `N`), highlights before/after tables on the map, and reports whether the result was proven optimal.
- **Plain-English seating rules:** add or remove `apart`, `together`, and `near` (with `max_distance_m`) rules—hard or soft, with optional plain-text notes up to 80 characters—rendered with one shared plain-English formatter across the table panel, Rules panel, and conflict messages. Pending rules roll back automatically on the server if a run is infeasible, times out, fails, or hits a stale plan version.
- **Side choice for late families:** requires Bride, Groom, or Either (`shared`), applies soft side preferences, and reports whether the side was honoured based on pre-solve free seats and needs on that side.
- **Find a family:** keyboard-accessible family search highlights the matching table on the 2D map and glides the 3D camera to it.
- **3D hall & Bride's walk:** lazy-loaded Three.js / React Three Fiber / Drei scene sharing `web/src/map/venueFixtures.ts` with the 2D SVG map (mandap, central Bride's aisle, cross aisle, side aisles, wall heaters, instanced chairs, and draught markers), auto-orbit (skipped when `prefers-reduced-motion` is set), a `"Bride's walk"` glide down the central aisle, and chair-height seat view (`S1..SN`) with `"As seen from here"` distances.
- **Guest check-in, QR cards & path to table:** planners can print QR cards (`QrCardsView`); guests open `?guest=1` (or scan `?guest=1&code=...`), check in via `POST /events/{id}/checkin`, and get an A* walking path on the 2D map from the main entrance (aisles-only when wheelchair needs apply).
- **Welcome pop-up, confetti, Hinglish caption & directions:** accessible `role="dialog"` welcome card with focus trap and Escape support, a marigold-and-confetti canvas burst (`<= 60` particles, `< 2.5 s`, auto-aborts on slow frames, skipped for `prefers-reduced-motion`), pre-written Hinglish captions (12 playful, 3 calm for elderly/wheelchair families), and plain-English directions derived from the computed path and `VENUE_FIXTURES`.
- **Guest-only 3D view:** opening `"Show me in 3D"` from the guest page runs `Hall3DView` in `guestMode`, showing neutral table colours, `"Your table"` highlight, camera glide, and seat view for the guest's own table while hiding occupancy counts, fill colours, jump list, seated families, rules, side filter, search, and planner controls.

## Where AWS fits

- **AWS Amplify:** hosts the React, Vite, TypeScript, and Tailwind web app (`amplify.yml` with `appRoot: web`).
- **Amazon API Gateway (HTTP API):** exposes public (`GET /health`, `POST /events/{id}/checkin`) and passcode-protected planner routes, with CORS restricted to localhost and `AmplifyOrigin`, default throttling (`20` burst / `10` rps), and tighter throttling on `/checkin` (`5` burst / `2` rps).
- **AWS Lambda:** Python 3.12 handlers (`ApiFunction`, `ValidateFunction`, `VerifyFunction`, `SaveFunction`, `ExplainFunction`) plus a **Lambda container image** (`SolveFunction`, 2048 MB, 60 s timeout) bundling `ortools` and `backend/core/`.
- **AWS Step Functions:** orchestrates `Validate -> Solve -> Choice -> Verify -> Save` (or `Explain` on `infeasible`, `unknown` timeout, or task failure), passing IDs between states rather than full payloads.
- **Amazon DynamoDB:** single-table store (`PK = EVENT#<id>`, `SK` prefixes `TABLE#`, `UNIT#`, `RULE#`, `PLAN#<version>`, `RUN#<runId>`, `LOCK`) using conditional writes for plan versions, event locks, and seat claims.
- **Amazon S3:** stores exported artifacts (`ArtifactsBucket`).
- **AWS SAM:** defines and deploys the backend stack (`backend/template.yaml`).
- **AWS Systems Manager (SSM) Parameter Store:** holds the planner passcode as a `SecureString` (`/shaadi-seating/planner-passcode`), read by `ApiFunction` at runtime.

```mermaid
flowchart LR
  U[React on Amplify] --> A[API Gateway] --> L[API Lambda]
  L --> D[(DynamoDB)]
  L --> S3[(S3 Bucket)]
  L --> SSM[(SSM Parameter Store)]
  L --> SF[Step Functions]
  SF --> V[Validate] --> O[Solve: CP-SAT Container] --> C[Verify] --> P[Save plan]
  O -- infeasible / unknown / error --> E[Explain / Rollback]
```

## Try it

- **Live site:** https://shaadi-seating.amplify.app
- **Demo video:** https://youtu.be/OO1nnjWWZNo?si=sM4zOO_xX0wj-sTg
- **Signed-out sample mode:** open the live site without unlocking (or open `?guest=1&sample=1`, or `?guest=1` without `VITE_API_URL`) to explore the bundled `event-hall-v2` sample with zero API writes.
- **Guest page demo codes (`?guest=1`, bundled sample mode only, no API calls):**
  - `DEMO2026` — playful caption, mid-hall left of the aisle (`Rao Party 7` at `B8`, 3 table-mates)
  - `DEMOMELA` — playful caption, large family right of the aisle near the entrance (`Nair Party 35` at `D8`, 1 table-mate)
  - `DEMOBARAAT` — playful caption, small family near the mandap (`Joshi Party 9` at `B2`, 3 table-mates)
  - `DEMOCALM` — calm caption, elderly family (`Kapoor Party 1` at `C9`, 2 table-mates)
  - `DEMOWHEEL` — calm caption, wheelchair family with aisles-only path (`Nair Party 5` at `B7`, 1 table-mate)
- **Sample `"Seated with"` list:** in bundled sample mode, the guest page also lists up to 9 family labels seated at the same table (`"Aap in parivaron ke saath baithenge:"` with a `"Sample"` badge). In live mode, this list is neither shown nor requested.
- **Live planner (passcode-protected):** the public site's planner passcode is private, kept in SSM Parameter Store, and never published. Judges can see the planner working in the demo video (`<VIDEO_URL>`) and in the signed-out sample mode, while [Run your own copy](#run-your-own-copy) gives anyone a full planner of their own. Unlocking with the passcode enables live solves, adding/undoing late families, adding/deleting rules, family search, the `"Demo: no free table"` filler helper, arrival resets, code rotation, and printable QR cards.

## Measured results

See [EVALS.md](EVALS.md) for full tables and methodology.

- **Local CP-SAT scaling (20 seeds `0..19` each):** `0` hard violations and `60/60` proven optimal across ~105 guests (mean `0.039 s`, p95 `0.047 s`, max `0.140 s`), 400 guests on `event-hall-v2` (mean `0.666 s`, p95 `0.765 s`, max `0.766 s`), and 800 guests (mean `6.020 s`, p95 `8.266 s`, max `8.672 s`).
- **Greedy baseline comparison (same 20 seeds per size):** greedy left families unplaced in `22/60` runs (`9/20` at ~105, `9/20` at 400, `4/20` at 800) and produced `1.09` to `11.56` mean hard violations on placed runs (`0` for CP-SAT).
- **Late-family re-plans on 400 guests (20 seeds each):** `0` violations, `20/20` proven optimal, and `20/20` matched the zero-preference minimum moves for late families of 4 (mean `0.40` guests, max `2`), 6 (mean `1.85` guests, max `4`), and the forced-move demo (mean `2.20` guests, max `3`).
- **Deployed AWS (`event-hall-v2`, 2048 MB solver Lambda in `ap-south-1`):** over 3 warm runs each, wall-clock ranges were `4.637–7.475 s` (normal solve), `8.323–9.392 s` (add late family), and `7.900–11.716 s` (rule change `apart`); the first run after idle (warm-up) took `17.042 s`.
- **Eval limits:** synthetic data only; units are families rather than individuals; the 100-guest runs (`100–109` guests) are slices of a `generate_aisle_event` witness plan and the 800-guest runs are two tiled copies of the 400-guest layout; deployed times are ranges over 3 warm runs plus 1 after-idle run from one client network; the greedy baseline is compared on violations and unplaced runs only.

## Security and privacy

- **Server-side random guest codes:** `POST /events/{id}/guests` ignores client-supplied codes and generates random 8-character codes using `secrets` (excluding `0`, `O`, `1`, `I`, `L`).
- **Code rotation:** `POST /events/{id}/codes:rotate` replaces all unit codes and invalidates old codes immediately.
- **URL & referrer hygiene:** `?guest=1&code=...` reads and immediately strips `code` and `event` from the address bar via `history.replaceState` before any network call; `web/index.html` sets `Referrer-Policy: no-referrer`.
- **Passcode handling:** stored in SSM Parameter Store (`SecureString`), checked server-side with `hmac.compare_digest`, kept in browser memory only (never in `localStorage`, `sessionStorage`, URLs, or git).
- **Throttling & CORS:** API Gateway throttles default routes (`20` burst / `10` rps) and `/checkin` (`5` burst / `2` rps route-wide). CORS allows only localhost and `https://shaadi-seating.amplify.app` (never `*`).
- **Minimal disclosure:** no guest codes appear in any API response except the passcode-protected `GET /events/{id}/codes` sheet (`Cache-Control: no-store`). In live mode, `POST /events/{id}/checkin` returns only the checking-in family's `label`, `size`, and `needs`, their table, and public table geometry/metadata—never occupancy, other families, or codes. `Hall3DView` in `guestMode` displays no seat counts, fill levels, or other families.
- **Synthetic data only:** all bundled and generated events use synthetic family names and synthetic data from `data/generate.py`.

## Limits and next steps

- **Families, not individuals:** the solver assigns whole family units to one table; separating two people in one family requires splitting the unit first.
- **Optimality depends on status:** moved-guest counts are proven minimal only when the solver returns `optimal` within the 15 s limit (`feasible` results are valid and verified, not proven minimal).
- **Pre-written captions:** Hinglish welcome captions come from a fixed, reviewed bank (12 playful, 3 calm); no generative model is used.
- **Live `"Seated with"` list:** not built in live mode; next step is an opt-in per-event setting (off by default) returning family labels only.
- **Initial docs commit:** the first commit holds planning documents (`AGENTS.md`, `ARCHITECTURE.md`, `BUILD_PROMPTS.md`, `TESTING.md`) written at the start of the event.

## Run locally

### Backend & solver tests

```bash
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pytest
```

### Web tests, dev server, and build

```bash
npm --prefix web ci
node --experimental-strip-types --test web/src/hall3d/hallMath.test.ts web/src/guest/pathfinder.test.ts web/src/guest/guestUrl.test.ts web/src/guest/delight.test.ts
npm --prefix web run dev
# For mobile testing over Wi-Fi:
npm --prefix web run preview -- --host
# Production build:
npm --prefix web run build
```

### Backend deploy (AWS SAM)

See [Run your own copy](#run-your-own-copy) below for full guided deployment, passcode setup, seeding, and frontend wiring steps.

## Run your own copy

To deploy and run a full, unlocked planner of your own:

### 1. Prerequisites

- AWS CLI, AWS SAM CLI, Docker (for the `SolverFunction` container image), Node.js, and Python 3.12.

### 2. Build and deploy the backend

```bash
sam build --template-file backend/template.yaml
sam deploy --guided --template-file backend/template.yaml
```

When prompted by `sam deploy --guided`:
- **`PasscodeParamName`:** leave the default `/shaadi-seating/planner-passcode` (or enter your chosen SSM parameter path).
- **`AmplifyOrigin`:** enter your frontend HTTPS origin with no trailing slash (`https://<YOUR_AMPLIFY_DOMAIN>`), or `http://localhost:5173` if running only locally (`http://localhost:5173` and `http://127.0.0.1:5173` are also allowed by `backend/template.yaml`).

Save the `ApiUrl` stack output printed at the end of the deploy.

### 3. Create your own planner passcode

Generate a long random passcode and store it as an SSM `SecureString` at the same `PasscodeParamName` the stack reads, without echoing it. Your planner passcode is yours alone, is never committed, and should be rotated after any demo.

**PowerShell:**
```powershell
$env:SHAADI_PASSCODE = [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
aws ssm put-parameter --name /shaadi-seating/planner-passcode --type SecureString --value $env:SHAADI_PASSCODE --overwrite --region <AWS_REGION> --profile <AWS_PROFILE>
```

**Bash:**
```bash
export SHAADI_PASSCODE="$(openssl rand -base64 24)"
aws ssm put-parameter --name /shaadi-seating/planner-passcode --type SecureString --value "$SHAADI_PASSCODE" --overwrite --region <AWS_REGION> --profile <AWS_PROFILE>
```

### 4. Seed `event-hall-v2` and run the initial solve

With `SHAADI_PASSCODE` set in your environment, run:

```bash
python scripts/seed_event.py <API_URL>
```

### 5. Set `VITE_API_URL`, run the web app, and unlock

**PowerShell:**
```powershell
npm --prefix web ci
$env:VITE_API_URL = "<API_URL>"
npm --prefix web run dev
```

**Bash:**
```bash
npm --prefix web ci
VITE_API_URL="<API_URL>" npm --prefix web run dev
```

Open `http://localhost:5173`, paste your own `SHAADI_PASSCODE` into the planner unlock field, and click **Unlock**.

## AI tools used

- **Google Antigravity:** writing application, solver, infrastructure, and test code.
- **Claude Code:** analysing the reference video and writing design notes.
- **Claude in chat:** planning, prompts, and review.

All code was reviewed and tested by me.

## Credits and licences

### Frontend runtime & build packages (`web/package.json` / `web/node_modules`)

| Package | Version | Licence |
|---|---|---|
| `react` | `19.3.1` | MIT |
| `react-dom` | `19.3.1` | MIT |
| `three` | `0.187.0` | MIT |
| `@react-three/fiber` | `9.8.2` | MIT |
| `@react-three/drei` | `10.7.9` | MIT |
| `qrcode` | `1.5.4` | MIT |
| `vite` (dev/build) | `6.4.6` | MIT |
| `tailwindcss` (dev/build) | `4.3.5` | MIT |

### Python libraries (`backend/solver/requirements.txt` & environment metadata)

| Package | Version | Licence |
|---|---|---|
| `ortools` | `9.15.6755` | Apache 2.0 |
| `boto3` / `botocore` (AWS Lambda Python 3.12 runtime) | Lambda runtime | Apache 2.0 |
| `pytest` (dev/test) | `9.2.0` | MIT |
| `numpy` (local venv) | `2.5.5` | BSD-3-Clause (with 0BSD, MIT, Zlib, CC0-1.0) |
| `pandas` (local venv) | `3.1.2` | BSD-3-Clause |
