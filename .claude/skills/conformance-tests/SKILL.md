---
name: conformance-tests
description: Write black-box conformance tests from the clause ledger, without reading the implementation. Use after spec-intake and after every spec twist.
---

# Conformance tests

Run in a session started with `SPEC_ROLE=testwriter`, in its own worktree on branch `lane-testwriter`. You are the stand-in for the judges' hidden suite. Read `docs/spec/`, plus the `Makefile`, the compose file, `package.json` and the lint and TypeScript config to run the suite. Do not open `src/` or any builder notes: tests written from the code repeat the code's mistakes.

- Tests live in `tests/conformance/` and drive the app only from outside, against the stack that `docker compose up` starts (HTTP, CLI, browser). No imports from the app.
- Every test title starts with the clause ids it proves, for example `C-014 C-015 rejects a negative quantity with 422`. `scripts/trace_check.py` reads these. Clause ids appear only in test titles: never in describe titles, comments or helper names, which would credit every test near them.
- The suite is linted and type-checked by `make verify` like any code, with no disable directives.
- Assert what the spec states exactly: status code, field names, types, ordering, error shape. Where the spec is silent, assert nothing; do not invent requirements.
- Agent-written suites pass review but miss cases. For each clause write, in this order: the stated case; each stated error; each boundary of each stated limit (at, below, above); empty, missing, null, wrong type, oversized; then combinations with neighbouring clauses (two files where one was shown, filter plus pagination, update then read, the same request twice, two users).
- Add a load folder `tests/conformance/load/`: for every clause that changes state, the same check under concurrent requests (no lost update, no duplicate, no 5xx), tagged with the same clause id.
- Add a security folder `tests/conformance/security/`: for every route in the contract, no auth, another user's auth, injection strings in each field, oversized body.
- The suite reads its base URL from `CONFORMANCE_BASE_URL`, then `BASE_URL`, then the spec's address.
- Each test creates its own data and passes in any order.
- Tests that wait for a real timeout or expiry go in `tests/conformance/expiry/`, which the fast conformance script skips. Start their waits concurrently so the suite waits once.
- Console output is one line per failure with the clause id, the request and the difference; full detail goes to `test-results/`. Emit JUnit XML to `test-results/junit.xml`.
- Prove the suite bites: before the app exists every test fails. When a builder says a clause is done, the mutation lane (KICKOFF step 4), in its own throwaway worktree that may edit `src/` and never lands, breaks that behaviour (wrong status, off-by-one limit, missing check) and the clause's tests must fail. A change that survives comes back to you as a new test to write. Do not break the app from this lane.
- Finish with `python3 scripts/trace_check.py --junit test-results/junit.xml --write docs/TRACEABILITY.md`.

Builders cannot edit this folder. They report a test they think is wrong in `docs/spec-disputes/<lane>.md` with the clause id and the spec quote. On every fetch, read `docs/spec-disputes/` and `tasks/*.needs.md`. Settle each dispute against SPEC.md, never against the code: answer under the entry, mark it resolved or rejected, and land the fixed test with it. After each land, lower `uncovered_at_most` and `retired_tags_at_most` in `docs/spec/clauses.json` to the real counts.
