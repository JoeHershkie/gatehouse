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
