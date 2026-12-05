# Big-twist playbook

The rehearsal twists were value changes (a hold time, a maximum). A real twist may move the design. Run the skill's steps 1 to 8 as always; this page adds, per kind of twist, the lead's first moves and what to re-derive. Identify the kind in the first five minutes from the announcement text; a twist can be two kinds at once (do both rows).

For every kind:
- Before touching code, write the ADR (skill step 6) naming the boundary that moves. A big twist that is bolted on shows up in the architecture score.
- Re-derive from the ledger, never from memory: `python3 scripts/trace_check.py` after the intake is the work list. Then grep `tests/conformance/` for every literal the twist changes (a field name, a path, a header, a status code), because the trace check only sees clause tags.
- Gemini gets the twist too: START-HERE section G3 (`antigravity/room.sh holdout`, then the twist paste). At the next checkpoint run a G2 audit on the twisted app.
- Questions the twist leaves open go to `docs/spec/ambiguities.md` and to Joey at once, as for intake.

## 1. Data model change (new entity, changed relationship, field split or merged, new required field)
First moves:
1. A new migration that moves existing rows (never edit an old migration; the graders may boot from an empty database, but a restart on old volumes must still work, and `gate.sh all` restarts once on its volumes).
2. Constraints in the database first (FK, unique, check, NOT NULL with a backfill), then the shared types, then the OpenAPI document.
3. Decide in the ADR what happens to rows created before the twist (default, backfill or reject) and write it as a clause reading.
Re-derive: every clause that reads or writes the changed entity (create, list, get, filters, sort, pagination, counts), every clause whose error case depends on it (404 vs 409 vs 422), concurrency clauses on it (locks: `FOR NO KEY UPDATE` on parents of new FKs), and load scripts in `gates/load/` that create it.

## 2. Auth model change (new roles, auth added where there was none, token type change, per-user ownership)
First moves:
1. One owner module for the credential check, still default deny at the router: every route gets an explicit policy in one table; the public allowlist is re-read line by line.
2. Ownership moves into the queries (`WHERE owner_id = ...`); grep for every query on an owned table.
3. A credential with no way to obtain it from a bare boot breaks zero setup: give it a committed default in compose when graders must know it, and log the conflict in `docs/spec/ambiguities.md` (CLAUDE.md, Gates).
4. Update `gates/auth.sh` and `GATE_FUZZ_ADMIN_HEADER`, and the OpenAPI security schemes (a claim header is a parameter, a credential is a scheme: ADR 0006 pattern from rehearsal B), or fuzz and ZAP stop reaching the routes.
Re-derive: every route's 401/403/404 clauses, cross-user tests (user A cannot read, change or delete B's rows, and gets 404 not 403 if the spec says so), the security conformance folder, load scripts' headers.

## 3. New non-functional requirement (rate limits, multi-tenancy, idempotency, pagination limits, latency or throughput target, audit log)
First moves:
1. Name the one place it lives: rate limits in one middleware with its store (Postgres or in-process; say which survives a restart and why in the ADR); tenancy as a column plus a query filter enforced in the data layer, never per route; latency targets as a k6 threshold in `gates/load/` before any tuning.
2. Make the number a config value with the spec's value as the committed default.
3. A limit the gates trip: k6 and Schemathesis will hit a rate limit. Give the gate tools a documented bypass only if the spec allows one; otherwise lower their rate in `gates/gates.env` and say so in `docs/LOAD.md`.
Re-derive: a black-box test for the limit itself (at, just over, reset after the window), tests that run fast loops and will now trip the limit (fix the test's pacing, not the app), tenant isolation tests across every list and get, load numbers in `docs/LOAD.md`.

## 4. Breaking API rename (paths, field names, status codes, error format, versioning)
First moves:
1. Change the contract in one land: OpenAPI document, shared types and the error-format owner module. If the spec keeps the old names alive, route both to one handler; never duplicate handlers.
2. Builders do a mechanical rename in their lanes after that land; no behaviour change in the same commit (CLAUDE.md: structural or behavioural, never both).
Re-derive: every conformance test literal (paths, field names, codes: grep, since the trace check cannot see them), the docs that show requests (README walk-through, `docs/DEMO.md`: regenerate from real output), `gates/load/*.js` paths and `gates/gates.env` (`GATE_HEALTH_PATH`, `GATE_OPENAPI`), and the healthcheck in compose.
