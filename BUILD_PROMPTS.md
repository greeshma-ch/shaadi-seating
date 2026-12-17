# Day 1 build prompts (Antigravity)
Run in order. Do not start the next until "Done when" passes. Commit after each.

## Before you start (by hand)
- Verify student status on AWS Builder Center.
- Create an empty public GitHub repo and add these docs.
- Use an IAM Identity Center or IAM user for the CLI, not root access keys.
- In ap-south-1, check that your account can invoke a Bedrock model.

## 1. Scaffold
Read AGENTS.md and ARCHITECTURE.md. Create the repo layout, a Vite React TypeScript app with
Tailwind, a SAM project with one GET /health Lambda, pytest, and .gitignore. No features yet.
Done when: web builds, `sam build` passes, one test passes.

## 2. Data and verifier
Implement core/models.py and data/generate.py (seeded: 400 guests, 44 tables of 10, about
120 family units, 20 rules, some elderly and wheelchair). Then implement core/verifier.py,
which returns every hard-rule violation for a plan. Test each rule with a passing and a
failing case.
Done when: the generator gives identical output for the same seed and all tests pass.

## 3. Solver
Implement solver/model.py as described in ARCHITECTURE.md: solve(event, previous_plan=None).
Include moved-guest penalty, fixed arrived units and infeasibility reporting. Do not import
the verifier in the model; tests use it to check output. Add a CLI that prints solve time,
violations, preference score and guests moved.
Done when: 400 guests solve with 0 violations; adding a family of 6 re-solves; an impossible
input names the clashing rules. Report real timings.

## 4. Deploy the backend
Package the solver as a Lambda container. Add DynamoDB, S3 and the guests and plan routes in
template.yaml with least-privilege policies. Deploy to ap-south-1.
Done when: a deployed invocation solves the sample event. Report duration and memory.

## 5. Step Functions
Add the state machine: validate, solve, choice, verify, save, or explain. Retry transient
errors only, never an infeasible result. Wire POST /solve and GET /plan.
Done when: one success and one infeasible execution show correctly in the console.

## 6. First screen on Amplify
SVG floor plan from the deployed plan: tables coloured by fill, tap to list units, a Solve
button with loading and error states. Connect Amplify to the repo.
Done when: the public URL works on a phone and in a signed-out browser.

## Night review (Claude Code)
Review today's commits against AGENTS.md. List bugs by severity. Check verifier coverage,
IAM wildcards, secrets, and what happens on solver timeout. Do not change code until I agree.

## Later
- Fri: QR check-in, guest path, usher view, walk-ins.
- Sat: rule parser, 3D seat view, evals, freeze features by evening.
- Sun: video, writeup, submit early.
