# AGENTS.md

## Project
Shaadi Seating: seats 400 wedding guests under rules, re-plans with minimal moves, and guides guests to tables.
User: the bride's cousin who owns the seating sheet. Built for Winter Hacks, Dec 17-20 2026.
Read ARCHITECTURE.md before changing code.

## Stack
- web/: React, Vite, TypeScript, Tailwind, hosted on Amplify
- backend/: Python 3.12, AWS SAM, Lambda, API Gateway, Step Functions, DynamoDB, S3
- solver: OR-Tools CP-SAT in a Lambda container image
- AI: Strands Agents + Bedrock, only to parse typed rules

## Invariants (never break)
1. The LLM never assigns seats. It only proposes rules, and a human confirms them.
2. A plan is saved only if the independent verifier finds zero hard-rule violations.
3. The verifier must not import solver code.
4. A guest who has arrived is never moved by a re-solve.
5. Seat claims use DynamoDB conditional writes.
6. A guest endpoint returns only that guest's family, table and path data.
7. Synthetic data only. No real names or phone numbers.

## Working rules
- Reliability over cleverness. Small changes, one task per prompt.
- Show a short plan before editing more than 3 files.
- Write or update tests with every behaviour change. Run them and paste the result.
- Check current AWS, Strands and OR-Tools docs for APIs and versions; do not guess.
- No secrets in git. Ask before adding a dependency or an AWS service.
- Commit after each passing task with a descriptive message.
- Never rewrite or backdate git history.
