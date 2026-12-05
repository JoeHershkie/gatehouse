# Lane: testwriter

- Goal: black-box conformance tests for every active clause in docs/spec/clauses.json, written from docs/spec/ only.
- Owns: `tests/conformance/` `docs/spec/clauses.json` `docs/spec-disputes/` `docs/TRACEABILITY.md`
- Reads: docs/spec/ (SPEC.md, clauses.json, contract.md, ambiguities.md); to run the suite only: Makefile, docker-compose.yml, package.json, tsconfig.json, eslint.config.js. Never src/, db/ or builder task files.
- Acceptance: every active clause has stated, error and boundary tests; tests/conformance/load/ and tests/conformance/security/ exist; `uncovered_at_most` is 0; `make verify` green.
- Out of scope: app code, builder lanes' unit tests.
- Notes:
  - Runner: `node:test` with `node:assert` and global `fetch`, TypeScript run directly by Node (import with `.ts` extensions; no enums or parameter properties). `npm run test:conformance` (everything) and `npm run test:conformance:fast` (skips tests/conformance/expiry/) write test-results/junit.xml; `make conformance` runs it against the worktree stack. Shared helpers live under tests/conformance/ (e.g. a client that registers users and orgs) and are linted and type-checked by `make verify`.
  - Base URL: `CONFORMANCE_BASE_URL`, then `BASE_URL`, then `http://localhost:8080`.
  - Expiry tests need a short hold: run them against a stack started with `ORDER_HOLD_SECONDS` and `WEBHOOK_RETRY_BASE_SECONDS` set small (compose reads both from the environment); they skip with a clear message when the hold is the 600 s default.
  - Webhook tests start a receiver on the host and register it as `http://host.docker.internal:<port>/...` against a stack started with `WEBHOOK_ALLOWED_HOSTS=host.docker.internal`; the app container maps that name to the host.
  - Every test creates its own users, orgs and events (unique emails and slugs) and passes in any order and in parallel.
- ADR: 0450-0499
