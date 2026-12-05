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

## Follow-up T1 (lead, 12:37): C-143 on a webhook that exists
- docs/spec-disputes/triage.md is right. In `tests/conformance/lib/routes.ts`, `tenant()` keeps the placeholder webhook id when `WEBHOOK_ALLOWED_HOSTS` is empty, so "staff get 403 forbidden on every owner-only route" sends staff to a webhook that does not exist and expects 403. By SPEC.md's order (401, 404, 403, 400, 409) that request is a 404, as C-052 and "C-132 staff managing webhooks get 403" already assert. Have `tenant()` always create a real webhook: the allowed host when one is set, otherwise a made-up unresolvable public-looking host such as `https://hooks.gatehouse-test.example/x` (ambiguities.md: registration accepts a host that does not resolve). Staff on that real webhook get 403. Bundle with the C-530 dispute.

## Twist 1 (Addendum A, teams): spec-twist step 5
- Rewrite the 59 retired tags (`python3 scripts/trace_check.py` lists them) against their successors C-668 to C-683, and write tests for the 112 new clauses (C-572 to C-683), lowering `retired_tags_at_most` and `uncovered_at_most` with each land. tasks/twist.md "Tests the lead asks for" is the list of matrices, races and boundaries to cover. Record the failing clause ids for lane events in `tasks/testwriter.needs.md`.

## Follow-up T2 (triage, 13:50): moving a cancelled event off its team (C-663, C-259)
- Your needs file says B7 cannot be satisfied for a cancelled event. docs/spec/ambiguities.md "Decided without asking" settles it: a PATCH whose only field is `team_id` is a move and is allowed on a cancelled event, under the same move rules; any other field, or an empty body, on a cancelled event is still 409 `event_cancelled`. Add tests: an owner moves a cancelled event to another team or to `null` (200, `team_id` changed); a PATCH with `team_id` plus `title` on a cancelled event is 409; then the emptied team deletes with 204.
- Still open (lead, 15:50): no test on main covers this yet. Amended reading (docs/spec/ambiguities.md): only a `team_id` that changes the team counts as a move; a cancelled event PATCHed with its current `team_id` alone is 409 `event_cancelled`. Test that case too.

## Twist 2 (Addendum B): spec-twist step 5
- 191 new clauses C-684 to C-874 (`uncovered_at_most` 191) and 33 retired tags (`retired_tags_at_most` 33; C-380, C-396, C-401, C-419, C-471, C-571 are new this twist, the rest are left from twist 1). Lower both to 0 as you land.
- Recheck every test that passed before the twist for a value it changed: the ledger summary's exact keys, `total_cents` arithmetic, the export column list, waitlist promotion of a price-0 type, refund amounts, the ticket and order object keys if a test compares whole objects.
- The tests tasks/twist.md asks for, except the tenancy ones (testwritersec).

## Follow-up T3 (lead, 15:28; was labelled T2): suite bugs from the full gate on f085f2f
- `tests/conformance/security/addendum-b.test.ts`: "every new non-public route returns 401 ..." (C-039, C-040, C-687, C-689, C-692, C-829, C-831) throws `TypeError: Request with GET/HEAD method cannot have body` before reaching the app: send no body on GET and HEAD. The injection-string test (C-556, C-693, C-694, C-720) throws `Cannot read properties of undefined (reading 'every')` at line 151: the response it reads has no such list, so assert on the shape the contract gives, and fail with the response in the message.
- The perf file timed out seeding the spec dataset (C-539) while ten lanes were running; leave its timeout alone, `gates/gate.sh` runs it alone.

## Follow-up T4 (lead, 16:10): order-creation error precedence, organiser answer D5
- Pierre answered D5 at 4:02 PM: 400s such as `invalid_promo_code` come before any 409, then `sales_closed`, then `promo_code_already_used`, then `promo_code_exhausted`, then `seat_unavailable` or `sold_out`. Write one test per adjacent pair, each setting up both conditions at once and asserting the earlier error wins (for example a closed type with a code the user already used is `sales_closed`; an exhausted code on a sold-out type is `promo_code_exhausted`; a used and exhausted code is `promo_code_already_used`). Tag each test with the clauses of the two error codes it compares (C-720, C-867 and the C-874 aspects), and cite "D5, answered by Pierre 4:02 PM" in the test name. The organiser's answer is in docs/spec/ambiguities.md D5, not in the ledger, because SPEC.md has no such sentence.
