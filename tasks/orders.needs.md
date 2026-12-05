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
