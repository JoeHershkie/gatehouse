# gates: needs

## 1. Order creation p95 over 500 ms when 50 clients buy one ticket type (lane orders; C-536, C-546)
Evidence on a worktree stack at main 3e4a952+ (2026-12-05 12:00):
- `gates/load/latency.js`, 50 closed-loop clients, every order creation on one ticket type: `order_create` p95 2.24 s, p99 4.1 s (all six read routes p95 under 100 ms).
- Conformance `tests/conformance/load/latency.test.ts` "C-536 C-546 order creation p95 under 500 ms": p95 1325 ms, same shape (one ticket type).
- Spreading the same creations over 100 ticket types gives p95 167 ms, so this is contention on the one `ticket_types` row, not raw cost.
Reading of the cause: `createOrderTx` in `src/modules/orders/create.ts` takes `FOR NO KEY UPDATE` on the ticket type (`lockTicketTypes`) and then runs about eight more statements before commit (expire due orders, the sales-window query, a re-select, the order insert, the items insert, the counter update, the idempotency reply), so 50 buyers queue behind one row lock for the whole transaction.
Ask: the orders lane shortens the time that row lock is held, for example by inserting the order and items first and making the reservation one conditional `UPDATE ticket_types SET reserved = reserved + $q WHERE id = $1 AND quantity - reserved - issued >= $q RETURNING ...` as the last statement before commit (zero rows means `sold_out` and the transaction rolls back), with due-order expiry moved out of the hot path (the sweeper already runs every second). The oversell race in `gates/load/race-oversell.js` and the DB check stay as the guard.

Resolved by 7b95e09 (orders: take inventory and commit in one message). Rerun of `gates/gate.sh load-local` on main 5e3fccc: `order_create` p95 273 ms, p99 475 ms with all 50 clients on one ticket type; all seven load scripts pass.

## 2. `gates/auth.sh.example` holds a literal password (follow-up T2; lead file)
Follow-up T2 names `gates/auth.sh.example`, but the Owns line of `tasks/gates.md` lists only `gates/auth.sh`, so the land gate refuses it (exit 5). Ask: the lead either deletes `gates/auth.sh.example` (this spec's `gates/auth.sh` exists and replaces the template) or replaces its two `"password":"gate-Passw0rd!"` literals with one generated at run time, for example `pw="$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')"` used in both the register and login bodies. `gates/auth.sh` and `gates/load/lib/api.js` already generate every password at run time.

## 3. `gates/README.md` table lacks the graders steps (lead file)
After follow-up T1, `all` and `suites` add three result lines after the bare boot's: `graders-boot` (fresh volumes, same clone, project and port, with `GATE_GRADER_ENV` from `gates/gates.env` added; fails when the app container did not receive one of those variables, which means the compose file does not read `${VAR:-default}`), `conformance-graders` (the conformance command with those variables also set for the suite) and `conformance-restart` (`CONFORMANCE_RESTART=1 node --test tests/conformance/expiry/restart.test.ts` alone; PASS with a note when the file is absent). `gates/gate.sh graders` runs only those three from a fresh clone of HEAD. Ask: add these rows and the `graders` command to the README.

## 4. Order creation p95 is borderline under the graders' 5 s hold (lane orders; C-536, C-546)
`gates/gate.sh all` on main b89cee7 (2026-12-05 18:06 UTC, laptop also running other lanes' stacks): the conformance `load/latency.test.ts` "C-536 C-546 order creation p95 under 500 ms" passed on the bare boot (hold 600 s) and failed on the graders' boot (`ORDER_HOLD_SECONDS=5`): `create: p95 508 ms over 1447 requests with 50 clients (limit 500 ms)`. `gates/load/latency.js` on the bare boot passed. Reading: with a 5 s hold the expiry sweeper releases reservations on the same hot ticket type every second while 50 clients buy it, so it competes for that row lock. Ask: the orders lane checks the sweeper's lock footprint on `ticket_types` (batch per type, `SKIP LOCKED`, or short transactions) with a 5 s hold. The hidden suite may well run a short hold, as the room does (20 s).

## 5. For the lead: two conformance failures on main b89cee7 that are app/test disagreements, not gate issues
- `C-052 C-143 staff on an owner-only action get 404 for a target that does not exist and 403 for one that does`: `PATCH /api/orgs/{org}/members/{unknown}` as staff gives 403; the test wants 404. `docs/spec/ambiguities.md` ("Owner-only routes on a sub-resource") records 403. One of them must move (already raised in `tasks/testwritersec.needs.md`).
- The same test fails in both boots; the earlier graders-only run (main 752faf5) also failed C-530 and C-533 (unresolvable webhook host accepted, per the organiser answer), which the testwriter has since been asked to change.
