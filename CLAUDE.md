# Harness rules (every agent, every tool)

One-day build from a spec revealed at kickoff. Graded by outsiders: hidden test suite, security, correctness under load, architecture and docs. Must start with `docker compose up` from a clean clone and nothing else.

## Order of trust
1. Design that makes the mistake impossible (one owner module per dangerous capability, database constraints, narrow typed functions).
2. Types, lint and tests at zero tolerance from the first commit. No disable directives. No baselines.
3. Verification of the running app from a clean clone, with evidence.
4. Prose (this file, skills) for judgment only. A correction made twice becomes a check, not a line here.

## The spec is the only authority
- The spec arrives: run the `spec-intake` skill before any design or code. A twist arrives: run `spec-twist`.
- Every spec clause has an id in `docs/spec/clauses.json` and a black-box test in `tests/conformance/` that names it. `scripts/trace_check.py` holds this.
- Builders never edit `docs/spec/` or `tests/conformance/` (a hook blocks it). A failing conformance test means the app is wrong.
- Conformance tests are written by a session that never reads `src/`. A second suite is the holdout. It is written from docs/spec/ only, lives in a sibling folder ../holdout/ outside every worktree, and builders never read it. Its runner prints failing clause ids and counts only to docs/audit/holdout.md. A clause green in tests/conformance/ and red in the holdout means the app was built to the test: the builder rereads the clause, never the holdout. Copy the folder into tests/holdout/ at feature freeze.
- Do not guess at an ambiguity. Record it in `docs/spec/ambiguities.md` and tell Joey so he can ask in the room.

## Scope and time
- Never cut or defer scope because of a predicted duration. Never state a time estimate. Scope is the whole spec.
- Order work by score value: boot from clean clone, conformance, security, load, docs.
- Cuts happen only at the clock checkpoints in `KICKOFF.md`, from what is passing at that moment.

## Models
- Code-writing sessions (lead, lanes, test writer, auditor, security and docs passes) run on Opus 5.5 (`claude-opus-5-5`) at high effort, pinned in `.claude/settings.json` and the agent files. Gemini 4 Neon in Google Antigravity writes the holdout suite and runs second adversarial audits, from `../gemini-room/` (a read-only spec copy, no app source; see `antigravity/`). It never builds and never edits app code or the spec.

## Parallel work
Read `PARALLEL.md`. Contract first in one lead session, then lanes that own disjoint paths, landing only through `scripts/land.sh`.

## Gates
- `make verify` is the fast gate for every land. `gates/gate.sh all` runs on main after each slice and before the freeze. See the `gates` skill. Never weaken a gate to get green.
- Zero setup: the app is fully functional after a bare `docker compose up` from a clean clone, with no exported variables and no `.env`. Every secret or config the spec needs has a working value: the spec's stated value if it gives one; otherwise a committed non-secret default in compose when the graders must know the value; otherwise a value generated at first boot and persisted when nobody outside needs it. A security or audit finding is never fixed by making boot depend on an untracked value: that conflict (default credential versus zero setup) goes to `docs/spec/ambiguities.md` as a question for Joey to ask the organisers, with a decision record. `gates/gate.sh boot` boots with an empty environment and `all` runs the conformance suite against that boot.
- Defaults that keep the gates true: a framework that serves its own OpenAPI document, Postgres, a healthcheck on every compose service (Postgres: `pg_isready -h 127.0.0.1`, or it reports ready during first-boot init), migrations as a one-shot compose service, no dependence on an untracked `.env`, a non-root container user, no fixed `image:` name on a built service (compose tags it `<project>-<service>`, or use `${COMPOSE_PROJECT_NAME}-<service>`), so worktrees never share a tag.
- Auth is default deny at the router: a route with no declared policy fails to register. Public routes are one explicit allowlist. Ownership checks live in the query (WHERE owner_id = ...), never in a later if.
- A transaction that locks a row other rows reference by foreign key takes `FOR NO KEY UPDATE`, not `FOR UPDATE`: inserts of child rows take a key-share lock on the parent and deadlock against `FOR UPDATE` under load.
- Database tests in `make verify` run against a throwaway Postgres from `scripts/with-db.sh`, never a lane's compose stack.
- A bug fix lands with a test that failed before it.
- A commit is structural or behavioural, never both.

## Docs
- Docs are a scored product for judges, kept true by `scripts/docs_check.py`. They are never agent instructions.
- A design choice or an absorbed twist gets a decision record in the same change (`decision-record` skill).
- Generate what can be generated (API reference, traceability, load numbers). No comments in code; a constraint becomes a type or a test.

## Transcripts
Sessions are captured to `transcripts/` by hooks, with secrets redacted. Do not paste secrets or personal data into a session. The repo is public.
