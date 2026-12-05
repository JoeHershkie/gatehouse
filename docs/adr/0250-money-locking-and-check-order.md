# 0250. Refunds and event cancellation lock event, orders, tickets, then ticket types, and check in a fixed order

## Status
Accepted, 2026-12-05 13:00. Trigger: initial spec.

## Context
"At any moment, `gross_cents` equals the total of every order that was ever paid ... and `refunded_cents` equals the total price of every ticket voided by a refund or an event cancellation. The tests check this after concurrent buying and refunding." Refunds, payments, expiry, check-in and cancellation all touch the same orders, tickets and ticket type counters.

## Decision
- One transaction per refund: lock the order (`FOR NO KEY UPDATE`), then the named tickets, take the idempotency key, then lock the ticket types by id, void, decrement `issued`, call `releaseUnits`, insert the refund, its tickets, one `refund` ledger entry and `order.refunded`. Every writer that moves money or inventory locks in the order event, order, ticket type, so they queue instead of deadlocking.
- Event cancellation locks the event, then its live orders, then its ticket types, then re-reads the live orders: one that appeared in between (a waitlist promotion committed by a refund) makes the transaction retry, so no order escapes the cancellation. Every set operation (void, counters, refunds, ledger entries) is one statement, so a 10,000-ticket event cancels in one pass.
- The idempotency key row is inserted after the order lock, so a concurrent request with the same key waits on the order and then replays the stored response; a request that fails rolls the row back.
- Check order on the refund route: 404 (membership, then the order in this org), 403 (owner), 400 (body, key), then under lock: 409 `invalid_order_state` for pending, cancelled or expired orders, 400 for an empty list or a ticket outside the order, 409 `idempotency_conflict`, then per ticket in request order 409 `already_refunded` or `ticket_checked_in`. A pending order has no tickets, so `invalid_order_state` must come before the per-ticket 400 or it could never be returned. A `refunded` order is `invalid_order_state` too, and a replayed key answers before the state check (ADR 0252 replaces this ADR's first reading, which sent a `refunded` order through the ticket checks).
- The ledger summary is one aggregate query over the org's entries, run beside the page query.

## Alternatives rejected
- SERIALIZABLE transactions with retries: more aborts under the load test, and retries of webhook-producing work.
- Storing a running balance on the org: one more row every payment and refund would contend on, and a second source of truth beside the append-only entries.
- One ledger entry per ticket on cancellation: the organisers confirmed one per order (ambiguity A4).

## Consequences
The order row is the serialization point for everything about one order. A promoted waitlist order created during a cancellation costs one retry of the cancel.

## Held by
`tests/db/money/balance.test.ts` (concurrent payments, refunds and a cancellation keep the ledger balanced), `tests/db/money/refunds.test.ts` (same key and same ticket races), `tests/unit/money/rules.test.ts` (check order).
