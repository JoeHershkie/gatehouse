# 0200. Orders: one lock order, idempotency in the order's transaction, expiry on touch and by a sweeper

## Status
Accepted, 2026-12-05 13:00. Trigger: initial spec.

## Context
"The tests hammer this part with concurrent requests. Overselling a ticket type even once is the most expensive bug in the scoring." Order creation, payment, cancellation, expiry, refunds and waitlist promotion all move the same counters, and "Concurrent requests with the same key must still produce exactly one order."

## Decision
- **Lock order.** Every transaction that touches inventory takes locks in one order: event row (`FOR SHARE`, creation and waitlist join only, so an event cancel cannot slip between the "published" check and the commit), then order rows (`FOR NO KEY UPDATE`; batch paths use `SKIP LOCKED`, so they never wait on an order), then ticket type rows (`FOR NO KEY UPDATE`, all of them in one statement `ORDER BY id`). Counters change only under those locks; the `ticket_types_no_oversell` CHECK is the backstop.
- **Idempotency.** The first statement of the creation transaction inserts the `(user, 'order', key)` row with `ON CONFLICT DO NOTHING`. A concurrent request with the same key blocks on the primary key until the first commits or rolls back, then either replays the stored status and body (same request hash) or gets 409 `idempotency_conflict`. Any error rolls the row back with everything else, so a failed request never uses up its key. The hash covers the event id and the lines merged per ticket type and sorted.
- **Expiry.** A pending order past `expires_at` is expired, and its hold released, by whichever comes first: a pay, cancel or read of that order (pay and cancel commit the expiry, then answer 409 `invalid_order_state`); an order creation on the same ticket types (it reclaims due holds before checking stock); or the sweeper worker, every second. Lists show such an order as `expired` before the sweeper writes it.
- **Waitlist.** Released units go through `offerToWaitlist` while the ticket type row is still locked: each unit promotes the first person in line (a pending 1-unit order with a fresh hold, or a paid order with its ticket if the price is 0) and fires `waitlist.promoted` (and `order.paid` for a free one). Promotion happens only while the event is published and has not started; otherwise the unit simply returns to stock.

## Alternatives rejected
- SERIALIZABLE with retries: correct, but slower under the 50-client load and retries can still fail a request.
- An idempotency check before the transaction: two concurrent requests both miss it and make two orders.
- Expiry only by the sweeper: an order could be paid in the second between `expires_at` and the sweep, which the spec forbids.

## Consequences
The lock order is a contract for lane money too (refunds lock order, then ticket types; event cancel should lock event, then orders, then ticket types); a path that breaks it can deadlock, which Postgres detects and `withTx` retries. Order items are returned merged per ticket type, sorted by ticket type id.

## Held by
`tests/db/orders/create.test.ts` (50 concurrent buyers for 10 units, 20 concurrent same-key requests), `tests/db/orders/payment.test.ts` (10 concurrent payments, expiry on pay, read and sweep), `tests/db/orders/waitlist.test.ts`, `tests/unit/orders/rules.test.ts`.
