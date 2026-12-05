# Orders lane: requests and readings for the lead

## Readings taken where the spec is silent (please add to DECISIONS.md, or tell me to change them)
1. **Waitlist join precedence.** 404 (event not published, or type not in the event), then 409 `sales_closed` (event started), then 409 `not_sold_out` (`remaining > 0`), then 409 `already_on_waitlist`. A literal test only reaches the last when the type is sold out, so the order between the last two only matters if `quantity` was raised.
2. **Waitlist promotion after the event has started** does not happen: the unit goes back to stock (which is not on sale anyway). Promotion also needs the event to be `published`.
3. **Pay body.** `card_number` missing: 400 `validation_error`; present but not a string: 400 `invalid_card` (follow-up T2). A string other than the two test cards: 400 `invalid_card`. Precedence for pay: 404/403, then 400 (body, card), then 409 `invalid_order_state` (including expired), then 402 `payment_declined`.
4. **Order `items`** are merged per ticket type and returned sorted by ticket type id (the schema keeps no line position).
5. **A free waitlist promotion** fires `waitlist.promoted` and then `order.paid`, both with `{order}`.

## For lane money (lock order, see docs/adr/0200-orders-locking-idempotency-expiry.md)
Order creation and waitlist join take the event row `FOR SHARE` first, then ticket type rows in id order. Pay, cancel and expiry lock the order row, then the ticket type rows in id order. Event cancel should lock the event row, then orders, then ticket types, to avoid deadlocks (Postgres would detect them and `withTx` retries, so this is about latency, not correctness).

## No contract changes needed so far.

## NUL bytes in path ids (same as events N2)
Orders routes guard their own path ids (`src/modules/orders/params.ts` `pathId`: empty or containing `\u0000` is 404). If `pathParams` in `src/shared/route.ts` gets the shared fix, the orders lane drops its local guard.

## Deviation from a task note (answered: confirmed by the lead at 12:12, see tasks/orders.md)
The task note says "the database CHECK is the backstop, not the mechanism". On the order creation path the CHECK is now the mechanism: the counter UPDATE and COMMIT go to Postgres as one message and an oversell attempt fails the CHECK (409 `sold_out`). Measured reason and numbers are in docs/adr/0200-orders-locking-idempotency-expiry.md: C-536 (order creation p95 < 500 ms) failed at 3,247 ms with app-side check-then-update and passes now. Every other inventory path (pay, cancel, expiry, waitlist join and promotion) still locks with `SELECT ... FOR NO KEY UPDATE` and checks in code. Creation also commits with `synchronous_commit = off` (pending holds only; money paths stay synchronous).

## Twist 2 (Addendum B): plan for docs/plan/PLAN.md (orders lane does not own it; for the lead)
Vertical slices for the orders lane's clauses, ordered by clauses turned green per slice. Slice 1 landed at 799d1cf (ADR 0201 at 3dc64dd).
1. **Order body, pricing and promo on creation** (C-717 to C-725, C-728 to C-736, C-739 to C-743, C-752 to C-768: 45 clauses). `promo_code` in the body and the hash, `priceTicket` with the code's discount for covered types, `claimRedemption` after the order insert, `free` from `total_cents`, money and `promo_code` stored and replayed. Depends on lane events for `fee_cents` and `tax_rate_bps` in the API (landed c5f09df) and lane promos for the promo routes. Landed.
2. **Seats in orders** (C-807 to C-818, C-822: 13 clauses). `seats` lines, labels resolved by `seatLabelsByType`, `holdSeats` after the promo claim, `max_per_order` counts seats, seated waitlist promotion. Depends on lane events for seated ticket type creation (landed c5f09df). Landed with slice 1.
3. **Holder-only codes in order views** (C-856 to C-858: 3 clauses). `ticketsJson(tickets, callerEmail)`; `GET /api/me/orders` lists each order's tickets. Depends on lane transfers (landed 09f494e) for an end-to-end test. Landed with slice 1.
4. **Event cancel releases the code** (part of C-733 to C-735 by event cancel): lane money routes pending orders through `releaseHolds`; the orders database test lands after money.
5. **Conformance pass**: run the test writer's promo, fees, seats and transfer-visibility files against this lane's stack as they land; fix what fails with a failing test first.

## Twist 2: for lane money (event cancel through releaseHolds) (done by money at 837b416: the waitlist is cleared before releaseHolds)
`releaseHolds` (`src/modules/orders/inventory.ts`) offers each freed unit to the waitlist while the event row still reads `published`. In `cancelEventInTx`, delete the event's `waitlist_entries` (or set the event `cancelled`) before calling `releaseHolds`, or a pending order freed by the cancel promotes someone on a cancelled event.

## Twist 2: Follow-up T5 (promos.needs 1) is done without the export
`reclaimDueHolds` and the retry check in `createOrder` already find due orders that hold the same code through `orders.event_id` and `orders.promo_code` (upper case, set exactly when the order has a redemption), and reclaim them before `findUsablePromo` (landed 799d1cf; test "a cancelled or expired pending order releases its seats and its redemption" in `tests/db/orders/addendum-b.test.ts`). `dueRedemptionOrders` is not needed; if lane promos adds it, orders can switch to it in one line.

## Twist 2: requests from ADR 0201 (outside this lane's paths)
- `docs/adr/README.md`: add row 0201 to the orders table ("Orders under Addendum B: promo and seat orders lock their ticket types first; codes follow the caller's email", twist 2, `tests/db/orders/addendum-b.test.ts`).
- `docs/spec/contract.md` lock-order line: an order with a promo code or a seated line locks its ticket type rows `FOR NO KEY UPDATE` before the promo row; a plain quantity order still takes them in its final counter `UPDATE` (ADR 0200).
- Lint: only `src/modules/door/` and `src/shared/serialize.ts` may import `serializeTicket` (orders no longer does).
- Reading taken: `GET /api/me/orders` entries gain `tickets` (every ticket of the order, code only where the caller holds it), from "GET /api/me/orders still show the buyer every ticket of their order". An added field; nothing else in the list changes.
