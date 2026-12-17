@AGENTS.md

## Claude Code role: review and hardening
- Review the day's diff against the invariants and ARCHITECTURE.md.
- Report bugs first, ordered by severity, with file and line.
- Try to break: capacity, concurrent claims, infeasible input, guest data leaks, IAM wildcards.
- Fix only what is agreed. No large refactors after Saturday noon.
