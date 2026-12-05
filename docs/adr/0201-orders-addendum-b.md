# 0201. Orders under Addendum B: promo and seat orders lock their ticket types first; ticket codes follow the caller's email

## Status
Accepted, 2026-12-05 14:23. Trigger: twist 2 (Addendum B, promo codes, fees and tax, reserved seats, transfers). Builds on [0200](0200-orders-locking-idempotency-expiry.md).

## Context
Addendum B adds two locked counters to order creation: a promo code must never pass `max_redemptions` or be used twice by one buyer, and seats are taken all or nothing. The contract's lock order is event, ticket types by id, promo row, seats by label. ADR 0200's fast path takes the ticket type rows only in its last statement, sent with `COMMIT`. Locking a promo row before that reverses the order every release path uses (types, then promo, then seats), so an order creation and an expiry or cancel touching the same code deadlock, which Postgres breaks after a one-second stall. Addendum B also moves a ticket's code to whoever holds it after a transfer.

## Decision
- **Two create paths, one lock order.** An order with a `promo_code` or any seated line locks all its ticket types (`ORDER BY id`, `FOR NO KEY UPDATE`) before it touches the promo row or seats. A plain quantity order keeps the ADR 0200 fast path unchanged.
- **Error order (D5, confirmed by the organizer).** Body 400s, then `invalid_promo_code`, then `sales_closed`, `promo_code_already_used`, `promo_code_exhausted`, `seat_unavailable`, and `sold_out` at commit.
- **A seated line is a quantity line.** Lines of one type are merged, the labels kept in request order and `quantity = seats.length`, so `max_per_order`, pricing and `ticket_types_no_oversell` need no seat branch.
- **Idempotency hash** covers the event, each line (seat labels lower-cased and sorted) and the code upper-cased. The code is checked against the code format before hashing, because Unicode upper-casing could make a string that never matches hash equal to a real code.
- **Codes follow the holder.** Every order response renders tickets through `serializeTicketFor(ticket, callerEmail)`, which includes a code only when the caller holds that ticket; no caller can pass a flag to force it. An idempotent replay returns the stored response; a code in it that a transfer has since replaced no longer admits anyone.

## Alternatives rejected
- Locking ticket types on every order: it brings back the hot row held across round trips that ADR 0200 measured at 210 orders/s against 451.
- Moving the promo counter into the final statement: it keeps the fast path, but `sold_out` would then beat `promo_code_exhausted`, against D5. Kept as the fallback if the load gate shows promo orders hurting p95.
- Re-rendering tickets on replay: the replay would differ from the first response and add queries to the hot path.

## Consequences
Promo and seat orders on one ticket type serialise on its row for their whole transaction, and plain orders on that type queue behind them for that long. Correctness under concurrency rests on the one documented lock order.

## Held by
`tests/db/orders/addendum-b.test.ts` (pricing, free only at total 0, seats held then sold, `seat_unavailable` rolls back seat and redemption, promo races, overlapping seat race, holder-only codes), `tests/unit/orders/rules.test.ts` (seated line merge, hash), `tests/db/orders/create.test.ts` (oversell and same-key races).
