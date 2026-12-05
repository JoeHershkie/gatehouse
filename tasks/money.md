# Lane: money

- Goal: refunds, the ledger and event cancellation, with the ledger always balancing under concurrent buying and refunding, as SPEC.md "API: refunds, ledger and waitlist" (Refunds, Ledger) and the event-cancel rule in "API: events and ticket types" state.
- Owns: `src/modules/money/` `tests/unit/money/` `tests/db/money/`
- Reads: docs/spec/SPEC.md (Refunds; Ledger; "Cancelling an event"; Idempotency), docs/spec/contract.md, docs/spec/ambiguities.md (A4, A5, C-277), src/modules/orders/inventory.ts (releaseUnits, call only), src/shared/ (outbox.ts, serialize.ts refund/ledger/order/event, access.ts requireOwner, pagination.ts, validate.ts), db/migrations/001_schema.sql (refunds, refund_tickets, ledger_entries, tickets, orders, ticket_types).
- Acceptance: every conformance test naming a Refunds, Ledger or event-cancel clause passes; `make verify` green; a database test running concurrent refunds and payments on one org ends with `gross - refunded = net` and the invariants of SPEC "Ledger" holding.
- Out of scope: order creation and payment (lane orders), webhook delivery (lane webhooks).
- Notes:
  - Routes: `POST /api/orgs/{orgId}/orders/{orderId}/refunds` (owner), `GET /api/orgs/{orgId}/ledger` (owner), `POST /api/orgs/{orgId}/events/{eventId}/cancel` (owner).
  - A refund locks the order row, then the affected ticket type rows (by id), validates every ticket before changing any (all or nothing), voids them, decrements `issued`, calls `releaseUnits` per ticket type, writes one `refund` ledger entry and one `order.refunded` in the same transaction. Idempotent like orders, scope `refund`.
  - Ledger entries are insert-only (a trigger enforces it). `summary` covers the whole org whatever page is returned; it is on the p95 path with 5,000 entries, so compute it in one aggregate query.
  - Event cancel, in one transaction: void every non-void ticket (checked-in included), refund each paid order (one entry and one `order.refunded` per order, order ends `refunded`), cancel pending orders and drop their holds, clear the waitlist, set status `cancelled`, then enqueue `event.cancelled`. No waitlist promotion. Drafts and started events can be cancelled; a second cancel is 409 `event_cancelled`.
- ADR: 0250-0299

## Follow-up T1 (from triage, docs/spec/ambiguities.md "Owner-only routes on a sub-resource")
- `POST /api/orgs/{orgId}/orders/{orderId}/refunds` (`src/modules/money/refunds.ts`) and `POST /api/orgs/{orgId}/events/{eventId}/cancel` (`src/modules/money/cancel.ts`): staff get 403 `forbidden` whether or not the order or event exists. Today both look the sub-resource up before `requireOwner`, so staff naming an id that does not exist get 404. Order: membership (404), then role (403), then the order or event in this org (404), then the body (400). Add a database test for each route with staff and a made-up id that fails before the change. Same Owns as above.

## Follow-up T2 (from triage, 12:35): undo T1, 404 before 403 again
- Your money.needs 5 is right: SPEC.md says "return the first that applies in this order: 401, 404, 403, 400, then 409", so staff naming an order or event that does not exist get 404 (conformance C-052 tests exactly staff, a made-up event id and `/cancel`). Move the lookup back before `requireOwner` in `refunds.ts` and `cancel.ts`; staff on an order or event that exists still get 403. The ambiguities.md entry "Owner-only routes on a sub-resource" is withdrawn. Update the T1 tests to match. Same Owns.

## Twist 1 (Addendum A, teams; lead contract land)
- The lead moves `refunds.ts`, `ledger.ts` and `cancel.ts` onto the policy in `src/shared/access.ts`: refunds by an owner or a lead of the order's event (covered but not led 403, uncovered 404); the ledger for an owner (whole org) or a lead (entries of led events only, `summary` over the same entries, on every page); cancel stays owner-only but an uncovered event is 404 first. `enqueueWebhookEvent` now takes the event id. Acceptance: C-602, C-603, C-605, C-617, C-648 to C-650, C-671, C-677 to C-679; the v1 ledger invariants for owners stay green.
