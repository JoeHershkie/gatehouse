# Lane: orders

- Goal: order creation that can never oversell, idempotency, mock payments, expiry, cancellation, order and ticket reads, and the waitlist with automatic promotion, as SPEC.md "API: orders and payments" and the Waitlist part of "API: refunds, ledger and waitlist" state.
- Owns: `src/modules/orders/` `tests/unit/orders/` `tests/db/orders/`
- Reads: docs/spec/SPEC.md (API: orders and payments; Waitlist), docs/spec/contract.md, docs/spec/ambiguities.md, src/shared/ (outbox.ts enqueueWebhookEvent, serialize.ts order/ticket, access.ts, pagination.ts, validate.ts, ids.ts newTicketCode), db/migrations/001_schema.sql (ticket_types counters and the ticket_types_no_oversell check, orders, order_items, idempotency_keys, tickets, waitlist_entries, ledger_entries).
- Acceptance: every conformance test naming a clause in "API: orders and payments" and the Waitlist clauses passes, including the concurrency ones (no oversell, one order per idempotency key, no double payment); `make verify` green; a database test that fires 50 concurrent orders at a type with 10 left and gets exactly 10 units held.
- Out of scope: refunds, the ledger route and event cancellation (lane money), which call your `releaseUnits`.
- Notes:
  - Inventory changes only under `SELECT ... FOR NO KEY UPDATE` on the ticket type rows, locked in a fixed order (by id) to avoid deadlocks; `reserved` counts pending holds, `issued` counts non-void tickets. The database CHECK is the backstop, not the mechanism.
  - `src/modules/orders/inventory.ts` `releaseUnits` is your seam (signature fixed by the contract): offer each freed unit to the waitlist first (promoted user gets a pending 1-ticket order with a fresh hold, or a paid one if free; leaves the list; `waitlist.promoted` fires), else it stays on sale. Lane money calls it for refunds.
  - Idempotency: the `idempotency_keys` row is written in the same transaction as the order, so a failed request rolls it back and concurrent same-key requests serialize on its primary key. The body hash merges lines per ticket type and ignores order; the event id is part of it. Replays return the stored status and body.
  - Expiry: a pending order past `expires_at` is expired whenever it is read or acted on, in the same transaction that releases its hold; a background worker (`module.workers`) also sweeps due orders every second so promotions happen without a read. Pay or cancel after `expires_at` is 409 `invalid_order_state`.
  - Payment writes exactly one `payment` ledger entry (unique index backs this), issues one ticket per unit with `newTicketCode()`, stores only `card_last4`, and enqueues `order.paid` in the same transaction. Never log the card number or the request body.
  - Access: buyer, or owner/staff of the event's org, can read an order; pay/cancel is buyer only (org member gets 403, anyone else 404).
  - Order creation, order detail and the org order list are on the p95 path.
- ADR: 0200-0249

## Follow-up T2 (from triage, orders.needs reading 3)
- Pay with a `card_number` that is present but not a string (for example the JSON number `4242424242424242`) returns 400 `invalid_card`, not `validation_error`: SPEC.md says "Any other value returns 400 `invalid_card`". A missing `card_number` stays 400 `validation_error`. Add a unit or database test that fails before the change. Same Owns as above.

## Lead answer to orders.needs (12:12)
- Confirmed: order creation may take inventory with one conditional counter `UPDATE` whose `ticket_types_no_oversell` CHECK refuses an oversell (the UPDATE holds the row lock itself, so it is atomic). Every other inventory path keeps `SELECT ... FOR NO KEY UPDATE`.
- Confirmed: `SET LOCAL synchronous_commit TO off` on order creation only. A clean `docker compose restart` flushes the WAL, so nothing committed is lost there; only a host crash could lose the last fraction of a second of pending holds, never a payment, refund or ledger entry, which stay synchronous. Keep the oversell race and the restart persistence tests green with it.

## Follow-up T3 (from triage, Gemini audit 12:29 items 9 and 6)
- Expired holds linger until the next sweep, up to 1 s: past `expires_at`, `GET /api/events/{id}` still shows `remaining: 0` and joining the waitlist is 201 instead of 409 `not_sold_out` (later promoting the joiner from a hold that expired before they joined). Waitlist join must reclaim the type's due holds before it checks `remaining`, as order creation already does (`reclaimDueHolds`), and the sweeper should run every 250 ms or less so plain reads see released stock promptly. Add a database test with a hold that is due but not yet swept: the waitlist join is 409 `not_sold_out`.
- Lower: a reused `Idempotency-Key` with items that are invalid on their own (a ticket type not in the event, a quantity over `max_per_order`) answers 409 `idempotency_conflict`; SPEC orders 400 before 409. Check those two 400s before claiming the key only if it adds no statement inside the inventory transaction; otherwise leave it and say so in the done file.
- Same Owns as above.

## Follow-up T4 (from triage, cloud audit of 1f5e3e3, item 5; low)
- `GET .../waitlist/me` (`myWaitlistPosition` in `src/modules/orders/waitlist.ts`) answers a ticket type of a draft or cancelled event, including another tenant's, with a different 404 message from an unknown one, so a caller can tell unpublished ticket types exist. Join the event with `status = 'published'` in the existence check and use one 404 message for every miss. A database test that fails before the change. Same Owns as above.

## Twist 1 (Addendum A, teams; lead contract land)
- The lead moves `orderAccess` (`src/modules/orders/payment.ts`) and `listOrgOrders` (`src/modules/orders/reads.ts`) onto the policy in `src/shared/access.ts`: a buyer keeps their own orders (rule 9); staff in a team see orders only for events they cover (others 404, also on pay and cancel); the org order list is filtered in the query. `enqueueWebhookEvent` now takes the order's event id (one changed line per caller, named in the land's commit). Acceptance: C-610, C-616, C-619, C-620, C-673, C-675, C-676.
- Update (lead, 13:17): the contract is on main (69947e6, ADR 0005): `orgAccess`, `requireVisibleEvent`, `visibleEventsSql`, `ledEventsSql`, `requireRefundRight`, `requireOwnerOrLead`, `requireOrgOwner`, `managesTeam`, `mayCreateEventInTeam`, `mayMoveEvent` in `src/shared/access.ts`; `enqueueWebhookEvent` already takes the event id at every caller. To land Teams sooner, THIS LANE moves its own call sites listed above onto those functions (not the lead), with database tests through `addTeamMember`, `buildTeam`, `setEventTeam` in `src/shared/builders.ts`. `requireMember` and `requireOwner` stay until every lane has moved. Do this first, then any open follow-ups below it.
