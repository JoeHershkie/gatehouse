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

## Twist 2, Addendum B (3dc64dd ADR 0201, 799d1cf behaviour, b9fb811 event-cancel test, ce7f63a and ed40cbf needs, d1ef56c dispute)
- Order body: `promo_code` (string or null; other types 400 `validation_error`; any string not shaped like a code is 400 `invalid_promo_code` before hashing, so NUL and oversized strings never reach SQL) and per line exactly one of `quantity` or `seats` (labels `^[A-Za-z0-9-]{1,10}$`, 1 to 5,000). `mergeLines` merges seated lines per type in request order, rejects mixing and repeated labels ignoring case; `quantity = seats.length`, so `max_per_order` counts seats and the counter UPDATE and `ticket_types_no_oversell` back seated types too.
- Hash: `[event, lines, code]` with labels lower-cased and sorted and the code upper-cased (C-739 to C-741, C-816). Replays return the stored response with every money field and do not redeem again (C-742).
- Creation: an order with a code or a seated line locks its ticket types `FOR NO KEY UPDATE` before `findUsablePromo`, so locks follow event, types, promo, seats (ADR 0201); plain orders keep the ADR 0200 fast path. Error order: 400s, `invalid_promo_code`, `sales_closed`, `promo_code_already_used`, `promo_code_exhausted`, `seat_unavailable`, `sold_out` (D5). `priceTicket` gets the code's discount for covered types; `promo_code_id` and `promo_code` are stored; `free` is `total_cents = 0`.
- Due holds: on `sold_out`, `seat_unavailable`, `promo_code_exhausted` or `promo_code_already_used`, due pending orders sharing a type or holding the same code (`orders.event_id`, `orders.promo_code`) are expired in the retry before the promo lock. This also answers follow-up T5 without `dueRedemptionOrders`.
- Codes: `ticketsJson(tickets, callerEmail)` uses `serializeTicketFor`; no flag remains. Order creation, payment, order detail, `GET /api/me/orders` (entries gain `tickets`) and `GET /api/me/tickets` show `code` only to the holder (C-856 to C-858).
- Database tests: `tests/db/orders/addendum-b.test.ts` (14; the first 13 failed before the change): pricing and sums, free only at total 0, body errors, seats held then sold, `seat_unavailable` leaves no seat and no redemption, cancel and expiry and event cancel release the code and seats, k-of-N and one-user-N-keys promo races, overlapping seat race, holder-only codes, seated waitlist promotion without a promo. Unit tests in `rules.test.ts` for merge and hash.
- Checked on the running stack with curl: promo pricing, replay, conflict, already used, exhausted, invalid and NUL codes, seat errors, seat order, `seat_unavailable`, pay with seats, buyer versus owner code visibility; no 5xx in the app log.
- Conformance on this lane's stack at d1ef56c (default hold): the 20 files that failed in a whole-suite run on a loaded host give 258 pass, 4 fail, none an orders clause: C-039/C-040 new-route 401 tests ("Request with GET/HEAD method cannot have body", the test client sends a body on GET), C-720 injection test (reads the promo list as `data`; disputed in `docs/spec-disputes/orders.md`), C-368/C-679 (v1 three-key ledger summary; money's dispute). Under `ORDER_HOLD_SECONDS=5`: `expiry/orders`, `expiry/waitlist`, `promo-orders`, `seat-orders` 63 of 63 pass. Whole suite once under a 5 s hold on the loaded host: 1114 pass, 44 fail, all of them hold expiry under load, the default-hold checks (C-028, C-322), door's files before door landed, or the four above.
- Not verified: `load/latency.test.ts` (C-535, C-536). Its seeding requests time out on this host at load average 31 with 22 containers running, for every route, orders or not. The plain order path gains no statement in this twist; the gate run should measure it.
- No stubs.

## Follow-up T6 (0e7c1f6): no 100-line cap on an order's `items`
- `CreateOrderBody.items` takes 1 to 10,000 lines (`MAX_ORDER_LINES` in `create.ts`); the merge, the `max_per_order` check and the 1 MiB body limit are unchanged. 10,001 lines is 400 `validation_error`.
- Database tests in `tests/db/orders/create.test.ts`: "an order split into 150 one-unit lines of one type is one order of 150" (failed before the change) and "more than 10,000 lines is 400 validation_error". Unit test in `rules.test.ts`: 10,000 plain lines and 10,000 seated lines merge and hash in well under a second.
- Checked on the running stack with curl: 150 one-unit lines are 201, one pending order of 150 (7 ms); 10,000 lines over `max_per_order` are 400 `max_per_order_exceeded` (22 ms); 10,001 lines are 400 `validation_error`; 2,000 unknown ticket types are 400 `validation_error` (21 ms); a non-string `promo_code` is 400; a replay with the 150 lines split as 2 x 75 returns the stored 201. No error-level lines and no card number in the app log.
- Whole conformance suite on this lane's stack at 0e7c1f6 (default hold): 1421 tests, 1342 pass, 0 fail, 79 skipped (expiry and short-hold checks). Expiry files (`expiry/orders`, `waitlist`, `promos`, `seats`, `restart`, `edge/expiry/*`) under `ORDER_HOLD_SECONDS=5`: 25 pass, 0 fail, 2 skipped (they need Docker from the test runner).
- No stubs.
