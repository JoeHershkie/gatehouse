# Kickoff day runbook

The commands for the day, in order, copy-paste ready: [START-HERE.md](START-HERE.md).

## Before leaving home
- `gates/gate.sh pull` on home wifi (about 6 GB of images).
- `docker login`, then pull the stack's base images for the versions the contract will pin (the Node slim or Alpine image, `postgres`). The venue shares one IP, and anonymous Docker Hub pulls hit the rate limit (429).
- One real session in this repo, then check `transcripts/` holds it and no secret survived.
- Code-writing sessions run on Opus 5.5 (`claude-opus-5-5`) at high effort; Gemini 4 Neon in Antigravity writes the holdout suite and runs second audits from `../gemini-room/` (START-HERE, Gemini).
- Build under a clean Claude Code profile (`CLAUDE_CONFIG_DIR`). Account connectors from claude.ai (Gmail, Slack, Drive and the rest) still load in a clean profile once it is signed in; `.claude/settings.json` sets `disableClaudeAiConnectors`, and `claude mcp list` in the repo must print no servers.
- Check Settings, Usage. Have Codex, Cursor and Gemini signed in as fallbacks (`scripts/fallback.sh`).
- Create the empty public repo and push this harness as the first commit, after `git rm -r rehearsal/`: it holds a practice spec and its twist.

## This spec (Gatehouse), answers already known
- Freeze 7:00 PM ET: pushes after it are ignored. Speed points (10) go to earlier final commits, only at 80% or more of the hidden tests: once the gates and conformance are green, push the final commit and stop polishing.
- Bare `docker compose up`; API on `http://localhost:8080`, every route under `/api`; `GET /api/health` returns `200 {"status":"ok"}` within 60 s of `up`; data survives `docker compose restart`; tests reset with `down -v` then `up`. Every env var the spec lists has its default in `docker-compose.yml`; no hardcoded credentials elsewhere.
- Root deliverables: `README.md` (architecture, how to run the tests, known limitations), `HARNESS.md` (agent setup, where the harness files live; the files are in the repo), `DECISIONS.md` (every call where the spec is silent).
- First commit after 10:45 AM with fresh history (GitHub push times are checked). Public repo, link emailed by Joey before 7:00 PM.
- Never practised, so the lead plans these first and gives each a race or boundary test: the order oversell race (the most expensive bug in the scoring: lock the ticket type row with `FOR NO KEY UPDATE`, race scripts in `gates/load/`), DST-correct local event times, waitlist auto-promotion when tickets are released, CSV import and formula-injection-safe CSV export, webhook SSRF block (private addresses, redirects, DNS rebinding) with the `WEBHOOK_ALLOWED_HOSTS` exemption, and the p95 under 500 ms target with 50 clients on the seeded dataset (100 events, 10,000 tickets, 5,000 ledger entries).

## Questions to ask in the room (ranked by score impact)
1. What exact time is the freeze, and is it the last commit on `main` or a submitted SHA?
2. How does the hidden suite reach the app: port, base URL, required health endpoint? API only, or UI too?
3. If the spec is ambiguous, is the text or your answer authoritative, and are answers shared with everyone?
4. Does the twist replace earlier requirements or add to them? Are tests for the original behaviour still run?
5. What machine grades (CPU, RAM, arm64 or amd64, network during build and run)? Is there a boot timeout?
6. How are the four categories weighted? Is the hidden suite a pass rate or all-or-nothing per feature?
7. What does the security check do: scanner, manual pen test, dependency audit, secret scan?
8. What does the load test check: latency, error rate, or data correctness after concurrent writes? How many clients?
9. Do you run a bare `docker compose up` with no environment? Are seeded credentials or an admin account expected, and what value does your suite send for any secret the spec names (a token, an admin password)? May defaults be committed? (Until answered: the app must work with zero setup; a committed default beats an unset secret.)
10. Is a starter scaffold written before kickoff allowed, or only harness files?

## Stack defaults (the lead uses these unless the spec, the rules or the room say otherwise)
- TypeScript run directly by Node 24 (no build step), Fastify 5 with its TypeBox type provider, `@fastify/swagger` serving the OpenAPI document, Postgres 18, ESLint flat config.
- `node:test` with `node:assert` and global `fetch` for unit and conformance tests; `npm run test:conformance` writes `test-results/junit.xml`.
- The app listens on the port the spec names (Gatehouse: 8080 and `/api/health`, already set in `gates/gates.env`). A secret the graders must know gets a committed compose default (CLAUDE.md, "Zero setup").

## Sequence when the spec drops
**Rule zero: from the first fan-out to the freeze, one lead session drains `tasks/*.needs.md` and open `docs/audit/` findings without pause.** Three rehearsals in a row lost 77 to 140 minutes to a lane blocked on a lead file nobody looked at; one dedicated lead pass cleared the queue in 37 minutes.
Lanes are fast (builders finished in 15 to 20 minutes in both rehearsals); the serial path is intake and contract, so shorten it. Start the test writer as soon as the ledger exists: it writes from `docs/spec/` while the lead writes the contract, and lands after it. Boot a compose skeleton (health route, database, migrations service) first and fill the contract into it. Have the twist path ready before the twist: the `spec-twist` skill and a prompt for a fresh lead session.
1. Lead session, `SPEC_ROLE=intake`: `spec-intake` skill. Ambiguities go to Joey, who asks them at once.
2. Lead session: contract (OpenAPI, migrations, shared types, compose file, `STACK_VERIFY` in the Makefile, `tasks/<lane>.md` in the PARALLEL.md format (notes state constraints, never libraries), `docs/plan/PLAN.md` with the clauses grouped into vertical slices per lane, a conformance script that runs `mkdir -p test-results` first, a fast conformance script that skips `tests/conformance/expiry/`, make dev (starts the stack, refuses a second start), make logs (last 200 lines of every service), JSON logs with a request id, test output one line per failure), plus minimal true docs: each doc `scripts/docs_check.py` requires, with only what is already true and naming no folder that does not exist yet. Land it. `make verify` must be green on main before any lane starts. First clean-clone boot passes here, on an empty app.
3. In parallel from that commit: test-writer session (`SPEC_ROLE=testwriter`, never reads `src/`), and 4 to 6 builder lanes. The holdout suite is Gemini's (START-HERE section G), started after the first green gate, never a kickoff blocker. The Claude holdout lane is off: across three rehearsals it found no overfit clause and cost about 250K tokens; start it only if Antigravity is down (the fallback command in START-HERE section 4). Raise the lane count while land retries and conflicts stay low.
4. Standing lanes on main: `gates/gate.sh all` after each slice, `spec-auditor` agent (or, where agents cannot be spawned, a new `claude -p` session given `.claude/agents/spec-auditor.md` as its brief), security review where each finding is a failing test, docs pass, mutation lane, holdout run (Gemini), tidy lane (off by default, see below): structural-only commits (duplication, dead code found by coverage, oversized files, boundary lint), conformance green before and after, commit subject starts tidy:. Load numbers for `docs/LOAD.md` come only from the standing gate lane on main while no lane runs, since every stack shares one Docker VM; record the VM's memory with them.
   The standing lead lane drains `tasks/*.needs.md` and the open findings in `docs/audit/` continuously: each request is done, refused with a reason in the needs file, or turned into a task; each finding gets a failing test and a fix.
   The mutation lane proves the suite bites: in a throwaway worktree on a branch named `mutation-*` it may edit `src/` to break one behaviour at a time, and each change must make that clause's tests fail. It never lands (`land.sh` refuses the branch). Auto mode refused this step inside the testwriter lane, so it runs only here.
5. Twist: `spec-twist` skill. Start the twist in a new lead session that reads the ledger, contract and plan from disk. Lanes pick it up on their next land.

## Research edits: on or off today
Evidence is the overnight report (rehearsals 1 to 3 and cloud runs).
| Edit | Today | Reason |
|---|---|---|
| 1. Holdout suite | Gemini on, Claude off | No overfit found in three runs at about 250K tokens; Gemini gives independent grading at no Claude cost. |
| 2. Default deny at the router | On | Security is scored and the rule costs nothing at build time; untested on the Mac but never seen to hurt. |
| 3. Tidy lane | Off, unless the usage reading at a checkpoint is under plan and gates are green | Untested; structural churn near the freeze risks conflicts with fix lanes. |
| 4. Builder loop (fetch and rerun conformance) | On | Weak help, but without it builders stop before the test writer's tests land. |
| 5. DEMO.md from real output | On (docs pass) | Untested but cheap, and a typed output is a docs-check finding waiting to happen. |
| 6. make logs and JSON logs | On | A lane found a deadlock from the app log in a cloud run. |
| 7. Fresh lead for the twist | On | Helped in two cloud runs: the twist lead reads the ledger from disk with no stale context. |

## Clock checkpoints (decide from what passes, never from a forecast)
Measured in rehearsals (2026-12-05, Opus 5.5 high and Fable 5.2 high, 6 lanes): first clean-clone boot 9 to 55 minutes after the spec; all gates green 55 to 136 minutes; twist to green 20 to 70 minutes (one outlier of 2 h 17 min when nobody drained the lead queue); builder lanes about 10 to 20 minutes each. The serial path (intake, contract, fix round, twist contract) is most of the clock.
Fill the times in once the freeze time is known.
- Every hour: read `docs/TRACEABILITY.md`. Failing clauses are the plan. Reorder lanes by score value.
- Freeze minus 90 minutes: no new lane starts on a clause that has no failing test yet.
- Freeze minus 60 minutes: feature freeze. Only fixes for failing gates and conformance tests land.
- Freeze minus 30 minutes: final docs pass, then `make freeze` (docs check strict, then `GATE_NO_CACHE=1 gates/gate.sh all`), transcript sweep and index, secret scan of `transcripts/`.
- Freeze minus 10 minutes: repo public, link submitted, clone it fresh one last time and boot it.
