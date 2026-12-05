# Harness

How this repo was built: a general-purpose agent harness, written before the event and copied in as the first commit, then used to build the app from the spec during the event.

## Agent setup
- **Coordinator (Claude, in a Claude project):** takes the human's instructions, starts the long-running threads below and relays between them. It writes no repo code. Every thread that touches the repo runs on the build Mac through Remote Control, each in its own git worktree under `../gatehouse-wt/`.
- **Lead (Claude Code, Opus 5.5, high effort):** one long-running session in its own worktree on branch `lead`, with account connectors off. It turns the spec into a clause ledger (`docs/spec/clauses.json`), writes the contract (OpenAPI, migrations, shared types, compose file), splits the work into lanes, starts the builders, and absorbs each spec addendum in a fresh lead session.
- **Triage (Claude Code, Opus 5.5, high effort):** a standing session that drains every lane's `tasks/<lane>.needs.md` and every open audit finding in docs/audit, turning each into a refusal with a reason, a task or a failing test, so the lead never becomes the queue.
- **Docs (Claude Code, Opus 5.5, high effort):** a standing session that keeps `README.md`, `HARNESS.md`, `DECISIONS.md` and the files in `docs/` true of `main` after every land (`docs-pass` skill, `scripts/docs_check.py`). It never edits app code, the spec or tests.
- **Research and review (Claude, Fable 5.2, in the cloud):** questions that need the web or a second read go to cloud threads with no access to the build Mac. They never write repo code.
- **Builder lanes (Claude Code, Opus 5.5, high effort):** one headless session per lane (`scripts/lane.sh`), each in its own git worktree and branch, owning a disjoint set of paths (`tasks/<lane>.md`, "Owns" line). Work reaches `main` only through `scripts/land.sh`, which rebases, runs `make verify` and refuses files outside the lane's ownership.
- **Test writer (Claude Code):** writes black-box conformance tests in `tests/conformance/` from the spec ledger only, never reading `src/`. A hook (`.claude/hooks/guard_spec_paths.py`) stops builders from editing the spec or these tests; only the test writer, the intake session and the lead's own branch may.
- **Independent checks (Gemini 4 Neon in Google Antigravity):** a different model family, so its blind spots differ from the builders'. It never builds and never edits app code or the spec. It has two jobs:
  1. **Holdout test writer** (skill `holdout`): writes a second black-box suite from the spec alone, over HTTP only, without ever seeing app source. It lives in `../holdout/`, outside every builder worktree, so no builder can read it; its runner reports only failing clause ids and counts to docs/audit/holdout.md. A clause green in `tests/conformance/` and red in the holdout means the app was built to the test, and the builder rereads the clause. The suite is copied into tests/holdout at feature freeze.
  2. **Second adversarial auditor** (skill `audit`): at each hourly checkpoint it boots a fresh clone of `main` like a grader, attacks it against the spec and writes a dated report in docs/audit. The lead turns each finding into a failing test and a fix.
- **The `antigravity/` folder:** everything Gemini needs, kept apart from the build. Gemini works in a sibling folder, `../gemini-room/`, never in this repo. `antigravity/room.sh` refreshes that room with a read-only copy of `docs/spec/`, Gemini's rules (`GEMINI.md`) and its two skills (`skills/holdout/`, `skills/audit/`); boots `main` for the holdout with short test settings (order hold, webhook retry delay, an allowed webhook host), or drops a remote-less clone into the room for an audit; and lands the only two things that flow back, the holdout result and the audit reports. `sweep.py` copies Gemini's conversations into `transcripts/antigravity/`, redacted.
- **Fresh-context reviewers:** a spec auditor (`.claude/agents/spec-auditor.md`), a security pass and a docs pass, each a new session that reads the repo from disk.

## Where the harness files live
| Path | What it is |
|---|---|
| `CLAUDE.md` | Rules every session follows |
| `START-HERE.md`, `KICKOFF.md`, `PARALLEL.md` | The day's runbook, the build sequence, and how lanes split work |
| `.claude/settings.json`, `.claude/agents/`, `.claude/skills/`, `.claude/hooks/` | Model pins, agent definitions, skills (spec intake, twist, conformance tests, gates, decision records, docs pass), guard and transcript hooks |
| `scripts/` | `lane.sh`, `fanout.sh` (start sessions), `land.sh`, `owns_check.py` (landing), `trace_check.py`, `quote_check.py`, `docs_check.py` (ledger and docs checks), `render-transcripts.sh`, prompts in `scripts/prompts/` |
| `gates/` | `gate.sh`: Semgrep, Gitleaks, Trivy, clean-clone boot, conformance, Schemathesis fuzz (`fuzz_triage.py`), k6 load and race scripts, OWASP ZAP |
| `antigravity/` | The Gemini room: `GEMINI.md` (its rules), `skills/holdout/` and `skills/audit/`, `room.sh` (syncs the room, boots the app for it, lands its results), `sweep.py` (its transcripts) |
| `tests/conformance/`, `tests/holdout/` (copied in at the freeze) | Black-box suites written from the spec |
| `transcripts/` | Every session's transcript, captured by hooks, secrets redacted |

## How to operate it
The full runbook, with every command in order, is [START-HERE.md](START-HERE.md); why each step exists is in [KICKOFF.md](KICKOFF.md). The commands that run the day, from the main checkout:

| When | Command | What it does |
|---|---|---|
| Spec released | `scripts/lane.sh lead --prompt lead-kickoff --role intake --spec <spec file> --bg` | Starts the lead in `../gatehouse-wt/lead`: spec intake into `docs/spec/clauses.json` (`spec-intake` skill), ambiguities into `docs/spec/ambiguities.md`, then the contract. Today the lead ran instead as a long-running Claude Code session over Remote Control in that same worktree, given the same prompt files. |
| Contract on `main` | `scripts/fanout.sh` | Starts the test writer and one builder per `tasks/<lane>.md`, each a headless `claude -p` session (`scripts/lane.sh`) in its own worktree on branch `lane-<lane>`. |
| Any time | `scripts/lane.sh --status` | Each session: running or ended, its log in `../gatehouse-wt/_logs/`, and the log's last line. `scripts/lane.sh <lane> --stop` stops one. |
| Every change | `scripts/land.sh` | The only way to `main`: takes a machine-wide lock, rebases a copy of the branch onto the remote `main` in a throwaway worktree, runs `make verify`, refuses files outside the lane's `Owns` line, and pushes fast-forward only. |
| After each slice | `gates/gate.sh all` | Clean-clone boot with an empty environment, conformance, Gitleaks, Semgrep, Trivy, Schemathesis fuzzing, k6 race and load scripts, OWASP ZAP. |
| Contract landed, then hourly | `antigravity/room.sh holdout`, `antigravity/room.sh audit`, then `antigravity/room.sh land holdout` or `land audit` | Refreshes Gemini's room with the spec (and, for an audit, a remote-less clone of `main`), and copies back only the holdout's failing clause ids and the audit reports into docs/audit. |
| Addendum released | `scripts/lane.sh lead --prompt lead-twist --role intake --spec <addendum file>`, then `scripts/fanout.sh --twist` | A fresh lead updates the ledger, contract and task files (`spec-twist` skill); the test writer rewrites the affected tests; the named builder lane absorbs the change. |
| Freeze | `make freeze`, then `scripts/render-transcripts.sh` | Docs check in strict mode and every gate with no build cache; then every session transcript, Gemini's included, is redacted into `transcripts/` and secret-scanned. |

The triage and docs threads ran the same way as the lead, each in its own worktree under `../gatehouse-wt/`, and landed through the same `scripts/land.sh`. The coordinator ran in a Claude project and wrote no code.
