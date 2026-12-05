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

## Twist 1, teams (1291ff0)
- `orderAccess` (`src/modules/orders/payment.ts`): the buyer always keeps their order (rule 9, C-619). An org member who is not the buyer gets it only if `seesEvent(orgAccess(...), event.team_id)`; otherwise it is null, so GET, pay and cancel are 404 (C-610, C-673, C-675, C-676). A member who sees the event is still 403 on pay and cancel.
- `listOrgOrders` (`src/modules/orders/reads.ts`) uses `orgAccess` and filters with `visibleEventsSql` on `events.team_id` in the query, so paging runs over the filtered list (C-616). `/api/me/orders` and `/api/me/tickets` are unchanged (C-620).
- Database tests `tests/db/orders/teams.test.ts` (5) through `buildTeam`, `addTeamMember`, `setEventTeam`; four failed before the change. `requireMember` is no longer used by this lane.

## Follow-ups T3 and T4 (3b23218 structural, b8e7a15, 5c0c964)
- Waitlist join reclaims the type's due holds (`reclaimDueHolds`, moved to `expiry.ts`) after locking the event `FOR SHARE` and before locking the ticket type, the same lock order as order creation. The reclaim commits even when the join answers 409 (`not_sold_out`, `already_on_waitlist`), so the released stock is visible at once. A reclaimed unit still goes to people already waiting first. The sweeper now runs every 200 ms.
- Reused `Idempotency-Key` with a body that is itself invalid: the 400 checks (type not in the event, over `max_per_order`) run only on the key-conflict path, so the normal path gains no statement; a replay with the stored body still returns the stored response even if the type changed since (C-337, C-054).
- `GET .../waitlist/me` joins the event with `status = 'published'` and answers every miss (unknown type, type of another event, draft or cancelled event, not on the list) with one 404 body.
- Database tests: three in `waitlist.test.ts`, one in `create.test.ts`; all four failed before the change.

## Acceptance at 5c0c964 + main (cb5c244)
- Orders, team-access, team-leads, idempotency, waitlist, payments and tenancy conformance files: 290 pass, 0 fail. Full fast suite: 925 tests, 1 failing (C-039, `GET /api/orgs/{300-char id}` without a token is 404, identity lane, already in its needs file).
- Expiry suite with `ORDER_HOLD_SECONDS=5` (orders, waitlist): 11/11. Load: latency (C-535 to C-546), load/orders, load/waitlist: 21/21.
- Checked on the running stack with curl: a member of Toronto > Music sees no-team and Music orders (pay and cancel 403) and gets 404 on Toronto and Sports orders; the org list shows 2 of 4 to them and 4 to the owner; outsider 404, no token 401; bad cursor and `limit=0` 400; the reused-key cases; the waitlist 404s. No error-level lines and no card number in the app log.
- Database tests `tests/db/orders/`: 47 pass.
