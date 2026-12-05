# 0253. Refunds, event cancellation and the ledger summary carry fees and tax

## Status
Accepted, 2026-12-05. Trigger: Twist 2 (Addendum B, spec v3), contract `751ee33`, ADR 0006.

## Context
"A refund returns each ticket's `price_paid_cents + tax_cents`. Fees are not refunded." "Cancelling an event refunds everything paid, fees included: `price_paid_cents + fee_cents + tax_cents` for each ticket." "Each void ticket records `refunded_cents`." "`summary` gains `fees_cents` and `tax_cents`: the fees and tax that have been charged and not refunded." Reading D1: a ticket refunded before the cancel keeps its `refunded_cents` and its fee stays charged. The owner's ledger is on the p95 path with 5,000 entries.

## Decision
- The refund route reads each ticket's stored `price_paid_cents`, `fee_cents` and `tax_cents` under its row lock, computes `refundCents(ticket, "refund")` per ticket (`src/shared/pricing.ts`), and writes it in the same `UPDATE` that voids the ticket. The refund's `amount_cents` and its ledger entry are the sum. Seats of the voided tickets are freed (`releaseTicketSeats`) before the units are offered to the waitlist (`releaseUnits`), so a promoted buyer can get the freed seat.
- Event cancel locks the event, the live orders and the ticket types as before. It then clears the waitlist and sets the event `cancelled`, **before** releasing anything, because `releaseHolds` offers freed units to the waitlist of any published event. Pending orders go through `releaseHolds` (reserved units, held seats, promo redemptions). Every ticket that is not void is locked, then voided with `refundCents(ticket, "event_cancelled")`, or 0 when it has no order (a comp). Its seat is freed, and one refund per paid order sums those tickets.
- Summary: `fees_cents` and `tax_cents` come from the tickets of each order behind a `payment` entry in the caller's scope. A fee counts unless an `event_cancelled` refund paid it back, and tax counts unless any refund did. It is one statement with the gross and refunded sums, driven by `ledger_entries(org_id, seq)` and `tickets(order_id)`, over the same scope condition as before (whole org, or the lead's events).

## Alternatives rejected
- Recomputing refund amounts from the ticket type's current price, fee or the event's tax rate: prices can change after purchase. The stored per-ticket values are what was paid.
- Deriving the fee paid back from `refunded_cents - price_paid - tax`: it gives the same number, but hides the reason. The refund row's `reason` states it.
- Summing fees and tax from `orders` minus a second scan of `refunds`: neither `tickets` nor `refunds` has an org index, so that is two more scans of the org's rows. The lateral read per payment entry uses existing indexes.

## Consequences
After an event cancel, the event's net is the fees kept on refunds made before it, not 0. Concurrency and lock order are unchanged: event, orders, ticket types, then promo rows and seat rows inside `releaseHolds` and `releaseTicketSeats`.

## Held by
`tests/db/money/identity.test.ts` (the ADR 0006 identity in SQL, exact summaries for owner and lead, transferred tickets, seats, promo redemptions, no waitlist promotion), `tests/db/money/balance.test.ts` (concurrent payments, refunds and a cancel with fees and tax), `tests/unit/money/rules.test.ts`.
