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

## Twist 2 (Addendum B): race scripts (2026-12-05)
Landed on main: 54f8a28 (shared helpers: event extras, promo code on orders, refund, check-in, transfer and promo requests; `lib/money.js` prices a ticket from SPEC.md, independently of the app), abadf9a (ledger with fee, tax and promo), 06eeb06 (transfer, promo, seats races), 04d0265 (ledger accepts 409 `invalid_order_state` for a refund that lost to a whole-order refund, C-378), fc83c27 and 09c6006 (transfer race reads final state from the owner's order view; the void ticket's holder gets 409 `ticket_void`), 66c8482 (seats race logs slow replies), 3d370b6 (needs 6 and 7).

- `race-transfer.js`: per round, one batch holds transfer vs CHECKINS check-ins with the old code, transfer vs owner refund, and six transfers of one ticket. It checks one winner per race and that losers fail as SPEC.md "Races" says (409 `ticket_checked_in` or check-in 404; refund 201 and transfer 200 or 409 `ticket_void`; one 200, rest 404), never a 5xx. Then it checks the final holder, status, `transfer_count` and `refunded_cents` (= price_paid + tax), the attendee list's holder and status, a new code that checks in, the old code 404, the old holder 404, the void ticket's holder 409 `ticket_void`, and `/me/tickets` per user. Counters `transfer_won_vs_checkin` and `transfer_won_vs_refund` show both outcomes happen (8 and 9 of 10 rounds on one run).
- `race-promo.js`: 16 users on a code with `max_redemptions` 5 (mixed case), plus one user on one code over 10 keys and 4 replays of one key, all in one batch. Then cancels race their own re-orders while winners pay and losers retry, then every buyer still without the code retries. Checks: exactly k orders, exactly one for the single user, replays alike, redemptions = orders holding the code (never above k, at most one per user), released redemptions taken again up to k, every order's money equal to the computed prices.
- `race-seats.js`: 24 overlapping 1-to-3-seat requests (random case and order), then refunds, cancels and payments racing 24 more. Checks: every order reply 201 or 409 `seat_unavailable` within 10 s, a 201 holds exactly the seats asked (labels as created), no seat in two live claims, and the public seat map sold/held/available equal valid tickets/pending orders/the rest, with `remaining` = available.
- `race-ledger.js`: fee 105, tax 1250 bps (899 + 105 rounds 125.5 up to 126) and a 10 % promo on each buyer's first order. Adds `fees_cents` = fee of every paid ticket, `tax_cents` = tax of paid tickets not refunded, refunds = price_paid + tax, and every order's and ticket's money fields against the computed prices.

### Acceptance evidence (worktree stack)
- `gates/gate.sh load-local` on main fc83c27 + the restored tree: all nine race scripts PASS. `latency` failed only under host contention (load average 30 to 100, ten stacks up). Rerun alone on 7c54c0d: PASS, every route p95 under 230 ms (`order_create` 226 ms).
- Each new race fails on a build with its guard removed (local, uncommitted, reverted):
  - transfer UPDATE without the holder and status conditions: transfer vs transfer gives several 200s.
  - Without only `status = 'valid'`: transfer vs check-in fails in 4 to 6 of 10 rounds, and the void-holder check fails in 10 of 10.
  - `claimRedemption` a no-op: more than k orders, more than one per user, redemptions 0.
  - `holdSeats` without `status = 'available'`: seats held twice, 5xx at payment, seat map wrong.
  - The ledger's money checks caught the build before fees and tax were stored (fee and tax 0 on every order).
- The conformance load races agree: `load/promos.test.ts` and `load/transfers.test.ts` all pass. In `load/seats.test.ts`, "overlapping seat requests at once" first failed only because it read `seat` from the attendee list, which omitted it (needs 6, lane door). It passes after the door fix.
- Full conformance suite, bare boot, worktree stack on main 893688e: 1,290 tests, 3 fail, 71 skipped. Both latency tests pass (C-535 C-540 to C-545, C-536 C-546) and every race test passes. The 3 failures are the Addendum B security tests the promos lane disputes as test bugs (239c0dd: a GET sent with a body, a list read as data). On the same build, all four Twist 2 race scripts pass (transfer 10/10, promo 8/8, seats 10/10, ledger 10/10 rounds).

### Not done in this lane
- The flaky door upload test in the land gate (needs 7) is the door lane's code. Needs 6 (attendee list fields) is resolved on main (893688e).
- No seeded fee, tax, promo or seat data in `latency.js`: SPEC.md's latency dataset and route list did not change in Addendum B.
