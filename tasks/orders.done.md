# Orders lane: done

Landed on main: 09d9c10 (orders, payments, expiry, reads, waitlist), 1a5d230 (NUL path ids are 404), 7b95e09 (order creation meets the p95 under load), 5e3fccc (follow-up T2: a present but non-string `card_number` is 400 `invalid_card`). This file lands after them.

## Acceptance
- Conformance, fast suite against this worktree's stack (`npm run test:conformance:fast`): 611 tests, 2 failing, neither naming an orders or waitlist clause (C-007/C-008/C-009 HARNESS.md paths: lead; staff 403 on webhook DELETE: webhooks lane).
- Expiry suite with `ORDER_HOLD_SECONDS=5` (`tests/conformance/expiry/orders.test.ts`, `expiry/waitlist.test.ts`): all pass. `expiry/restart.test.ts` with `CONFORMANCE_RESTART=1`: C-017 passes.
- Load: `tests/conformance/load/latency.test.ts` passes every route including C-536 order creation; `load/orders.test.ts` and `load/waitlist.test.ts` pass.
- Database tests `tests/db/orders/` (37), including 50 concurrent orders at a type with 10 left (exactly 10 held), 20 concurrent same-key requests (one order) and 10 concurrent payments (one charge).
- `make verify` green at every land.

## Stubs and open items
- No stubs. `src/modules/orders/params.ts` guards NUL bytes in path ids locally until `pathParams` gets the shared fix (events N2).
- `tasks/orders.needs.md`: readings for DECISIONS.md, the lock order for lane money, and one deviation from the task note (the CHECK decides stock on the creation path; see docs/adr/0200-orders-locking-idempotency-expiry.md) awaiting the lead's answer.

## Follow-up T2 (5e3fccc)
- Pay with `card_number` present but not a string (number, null, boolean, object, array) is 400 `invalid_card`; a missing `card_number`, a non-object body or bad JSON stays 400 `validation_error`. Database test `tests/db/orders/payment.test.ts` "a card_number that is present but not a string is 400 invalid_card" failed before the change. The OpenAPI body schema still documents `card_number` as a string.
- Checked on the running stack with curl (each case above, the declined card, a double pay at 409 `invalid_order_state`, a text/plain body); no error-level log lines and no card number in the app log.
- Orders conformance files (order-access, orders, idempotency, waitlist, payments, pagination, security/*, load/orders, load/waitlist): 159 pass, 0 fail. Full fast suite at 5e3fccc: failing tests are C-052 (event cancel by staff, lane money), C-132 and C-530 (webhooks), and one in "members" (identity); none names an orders or waitlist clause.
