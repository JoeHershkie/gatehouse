# gates: done

Landed on main: 0fa9957, d86b4db (scripts), 46fe0c7 (auth.sh fix), 3e4a952 (ADR 0400), a592c36, 209a065 (latency on one hot ticket type; needs file).

## What exists
- `gates/auth.sh`: registers a throwaway user (random email and password) against the given base URL and prints `Authorization: Bearer <token>`.
- `gates/load/race-oversell.js`, `race-idempotency.js`, `race-double-pay.js` (also pay against cancel), `race-double-checkin.js`, `race-ledger.js` (concurrent refunds and purchases, duplicate refunds), `race-last-owner.js` (mutual demotion, mutual removal, self-demotion, a ring of three), `latency.js` (seeds 100 events, 10,000 tickets, 5,000 ledger entries through the public API, then 50 clients over the seven SPEC.md routes at default limit, p95 under 500 ms per route).
- Shared helpers in `gates/load/lib/` (not run as gates: gate.sh globs only `gates/load/*.js`).

## Acceptance evidence (worktree stack, 2026-12-05)
- `gates/gate.sh load-local` on main 3e4a952: all seven scripts PASS; every race reached its invariant check in every round; the app log had no warnings or errors and no card numbers, tokens or passwords.
- Each race fails on a build with its guard removed (local, uncommitted mutations, k6 exit 99):
  check-in without `status = 'valid'` (12 of 12 rounds: two 200s for one code);
  payment without the order row lock (5xx from the ledger backstop);
  idempotency key never replayed (more than one order per key);
  ticket type lock and the no-oversell CHECK removed (held over quantity in 12 of 12 rounds);
  refund without the order and ticket locks (5xx);
  member change without the org lock (zero owners left).
- `latency.js` first failed on main (order creation p95 2.24 s with all 50 clients on one ticket type), filed in `tasks/gates.needs.md`. After the orders fix 7b95e09, `gates/gate.sh load-local` on main 5e3fccc passes all seven scripts: `order_create` p95 273 ms, every read route well under it.

## Stubbed or not done
- No webhook load script: the acceptance list does not ask for one, and the conformance webhook concurrency test already needs a receiver named in `WEBHOOK_ALLOWED_HOSTS`.
- `gates/gates.env` unchanged: the lead's values (port 8080, `/api/health`, `/openapi.json`) are right for this spec, and no script needs a variable passed in.

## Follow-ups T1, T2, T3 and the triage answer (2026-12-05)
Landed on main: 4c23e7f (T1: graders' boot), 4a9059c and db56610 (T2: auth.sh and auth.sh.example passwords generated at run time), 195e329 (T3: gitleaks `--log-opts=HEAD -v` and `gates/gate.sh selftest`), 38721ee (the zero-commit guard never matched gitleaks' colour-coded "0 commits scanned"; self-test case first failed, then passed), a02d4fd (`all` starts with the self-test), b89cee7 (README rows), plus needs items.

- T1: `all` and `suites` run the bare-boot conformance step unchanged, then `graders-boot` (same clone, project and port, fresh volumes, `GATE_GRADER_ENV` from `gates/gates.env` added; it fails if the app container did not receive each variable, checked with `docker inspect`), `conformance-graders` (the suite with the same variables set) and `conformance-restart` (`CONFORMANCE_RESTART=1 node --test tests/conformance/expiry/restart.test.ts` alone; PASS with a note when the file is absent). `gates/gate.sh graders` runs only those from a fresh clone. Negative check: `GATE_GRADER_ENV="ORDER_HOLD_SECONDS=5 GATE_PROBE_NOT_IN_COMPOSE=1" gates/gate.sh graders` fails `graders-boot` (exit 24) naming the variable.
- Evidence, `gates/gate.sh all` on main b89cee7: selftest, semgrep, gitleaks (126 commits of HEAD), trivy, boot, image-*, all seven load scripts, ZAP, graders-boot and conformance-restart (2/2) PASS; fuzz WARN; conformance and conformance-graders FAIL on app/test disagreements outside this lane (needs 4 and 5). Under the graders' variables only 3 tests skip (two restart tests, which run in conformance-restart, and the 24 h token test), so webhook delivery, expiry, waitlist and retry tests now run.
- T3 self-test: a token only on a side branch passes, the same token in HEAD's history fails, a repo with no commits fails. The old every-ref invocation flagged the side-branch token.

## Not done in this lane
- The `C-536` order-creation p95 under a 5 s hold (508 ms) and `C-052 C-143` staff 404 vs 403 are app or test changes, filed in needs 4 and 5.
