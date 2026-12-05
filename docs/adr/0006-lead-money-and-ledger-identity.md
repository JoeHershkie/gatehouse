# 0006. Money per ticket: one pure pricing function, values stored at order time, and the ledger identity

## Status
Accepted, 2026-12-05 14:07. Trigger: twist 2 (Addendum B, fees, tax and promo codes).

## Context
Addendum B prices every ticket separately: "Each ticket is priced when its order is created, and stores these values, which never change afterwards", with a promo discount per ticket, a fee that is never discounted, tax "rounded to the nearest cent, with halves rounded up", refunds that keep the fee and an event cancel that returns it. It also restates the ledger rules: "`gross_cents` equals the total of every order that was ever paid, and `refunded_cents` equals the sum of `refunded_cents` over every void ticket."

## Decision
- The ledger identity, in one sentence: the sum of `payment` entries equals the sum of `total_cents` over every order that was ever paid, and the sum of `refund` entries equals the sum of `refunded_cents` over every ticket, which is 0 unless the ticket is void; `net_cents` is the first minus the second, and no ledger row is ever updated.
- `src/shared/pricing.ts` is the only place that does money arithmetic, in integers: `priceTicket` (discount, price paid, fee, tax half up as `floor((base × bps + 5000) / 10000)`), `sumOrderMoney` (the order's five fields as sums over its tickets) and `refundCents` (price paid + tax for a refund; + fee for an event cancel).
- Order creation stores the per-unit discount, fee and tax on `order_items` and the sums on `orders`; payment copies the unit values to each ticket. Nothing reads a ticket type's current price, fee or the event's tax rate after the order exists.
- The database keeps it true: `orders_money_identity` (`total = subtotal - discount + fees + tax`), `tickets_refund_bounded` (`refunded_cents` 0 unless void, never more than what was paid), the append-only ledger trigger and the one-payment-per-order index from v1.

## Alternatives rejected
- Computing prices on read from the ticket type: a price, fee or tax change would rewrite old orders, which the spec forbids.
- Tax rounded once per order: the spec prices each ticket, and per-ticket refunds would not add up to what was charged.
- Floating-point percentages: rounding drift at the .5 boundary; integers only.

## Consequences
Refunds, event cancel and the summary read stored per-ticket values, so they are sums, never a recomputation. A future fee or tax change only affects new orders.

## Held by
`tests/unit/pricing.test.ts`, the CHECK constraints in `db/migrations/003_addendum_b.sql`, and the identity test the money lane writes first (`tests/db/money/`).
