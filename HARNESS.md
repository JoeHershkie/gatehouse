# Harness

How this repo was built: a general-purpose agent harness, written before the event and copied in as the first commit, then used to build the app from the spec during the event.

## Agent setup
- **Lead (Claude Code, Opus 5.5, high effort):** one interactive session in the Claude desktop app, Code tab, with account connectors off. It turns the spec into a clause ledger (`docs/spec/clauses.json`), writes the contract (OpenAPI, migrations, shared types, compose file), splits the work into lanes and then drains requests from lanes and audit findings until the freeze.
- **Builder lanes (Claude Code, Opus 5.5, high effort):** one headless session per lane (`scripts/lane.sh`), each in its own git worktree and branch, owning a disjoint set of paths (`tasks/<lane>.md`, "Owns" line). Work reaches `main` only through `scripts/land.sh`, which rebases, runs `make verify` and refuses files outside the lane's ownership.
- **Test writer (Claude Code):** writes black-box conformance tests in `tests/conformance/` from the spec ledger only, never reading `src/`. A hook (`.claude/hooks/guard_spec_paths.py`) stops builders from editing the spec or these tests.
- **Independent checks (Gemini 4 Neon in Google Antigravity):** a holdout test suite written from the spec alone, from a separate folder with no app source, and a second adversarial audit of the running app. Only failing clause ids and audit reports flow back (`antigravity/`).
- **Fresh-context reviewers:** a spec auditor (`.claude/agents/spec-auditor.md`), a security pass and a docs pass, each a new session that reads the repo from disk.

## Where the harness files live
| Path | What it is |
|---|---|
| `CLAUDE.md` | Rules every session follows |
| `START-HERE.md`, `KICKOFF.md`, `PARALLEL.md` | The day's runbook, the build sequence, and how lanes split work |
| `.claude/settings.json`, `.claude/agents/`, `.claude/skills/`, `.claude/hooks/` | Model pins, agent definitions, skills (spec intake, twist, conformance tests, gates, decision records, docs pass), guard and transcript hooks |
| `scripts/` | `lane.sh`, `fanout.sh` (start sessions), `land.sh`, `owns_check.py` (landing), `trace_check.py`, `quote_check.py`, `docs_check.py` (ledger and docs checks), `render-transcripts.sh`, prompts in `scripts/prompts/` |
| `gates/` | `gate.sh`: Semgrep, Gitleaks, Trivy, clean-clone boot, conformance, Schemathesis fuzz (`fuzz_triage.py`), k6 load and race scripts, OWASP ZAP |
| `antigravity/` | The Gemini room: its rules, skills and the script that syncs it |
| `tests/conformance/`, `tests/holdout/` | Black-box suites written from the spec |
| `transcripts/` | Every session's transcript, captured by hooks, secrets redacted |
