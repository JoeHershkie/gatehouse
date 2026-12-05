# Lane: testwritersec

- Goal: a black-box tenancy and role suite: for every route in SPEC.md, prove that no caller can read or change another org's data or act above their role, with the exact status the spec requires.
- Owns: `tests/conformance/tenancy/` `docs/spec/clauses.json`
- Reads: docs/spec/ (SPEC.md "Domain model and roles", "Permissions", the error precedence rules and every route table; clauses.json; contract.md; ambiguities.md); to run the suite only: Makefile, docker-compose.yml, package.json, tsconfig.json, eslint.config.js. Never src/, db/ or builder task files.
- Acceptance: for every route, tests for: no token (401), a bad or logged-out token (401), a user from another org (404, never 403), an attendee (404 inside an org), staff on owner-only actions (403), the buyer versus another user on order routes (404) and versus org staff (403 on pay and cancel), IDs from org A used under org B's path (404), and role changes that would escalate (staff adding or promoting members, a member editing their own role). `make verify` green.
- Out of scope: functional behaviour already covered by the main test writer in the rest of tests/conformance/.
- Notes:
  - Runs beside the main test writer (lane testwriter), which owns the rest of tests/conformance/. Touch only tests/conformance/tenancy/; write your own small HTTP helpers there.
  - In docs/spec/clauses.json change only `uncovered_at_most`, to the real uncovered count `python3 scripts/trace_check.py` prints. After every rebase, recompute it: a conflict on that line is resolved by taking the new real count.
  - Same runner and conventions as tasks/testwriter.md: node:test, titles start with the clause ids, base URL from CONFORMANCE_BASE_URL, then BASE_URL, then http://localhost:8080, every test makes its own users and orgs.
- ADR: 0500-0519
