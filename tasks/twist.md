# Twist 2: Addendum B, promo codes, fees and tax, reserved seats, transfers (spec v3, received 1:58 PM ET)

Spec text: `docs/spec/SPEC-v3.md` (appended to `docs/spec/SPEC.md`). Contract: `docs/spec/contract.md`, "Twist 2". Readings: `docs/spec/ambiguities.md`, "Addendum B" (D1 to D8 go to the organisers). Kinds: data model change, plus a tenancy change (who may see a ticket code). Tag `pre-twist-2`. Twist 1 (Addendum A, teams) is done; its task file is in git history before this change.

Builder lane: orders

Other builder lanes for this twist, all running at once after the lead's contract land (commit subject starts "Contract: Addendum B"):
- promos: `tasks/promos.md` (new module `src/modules/promos/`)
- seats: `tasks/seats.md` (new module `src/modules/seats/`)
- transfers: `tasks/transfers.md` (new module `src/modules/transfers/`)
- money: `tasks/money.md`, "Twist 2" (fees and tax in refunds, event cancel and the ledger)
- events: `tasks/events.md`, "Twist 2" (`fee_cents`, `tax_rate_bps`, seated ticket types)
- door: `tasks/door.md`, "Twist 2" (seat in check-in, attendees and export; seated CSV rows)
- gates: `tasks/gates.md`, "Twist 2" (race scripts: promo, seats, transfer, ledger)
- testwriter and testwritersec: `tasks/testwriter.md` and `tasks/testwritersec.md`, "Twist 2"

## Split of the work
- Lead, contract land: `db/migrations/003_addendum_b.sql`; the eight new codes in `src/shared/errors.ts`; `ticket.transferred` in `src/shared/types.ts` and the delivery type CHECK; every new field in `src/shared/serialize.ts` (promo code, seat, order money, ticket money, seat, transfer count, ledger summary type); the pure pricing function in `src/shared/pricing.ts` with unit tests; ADR 0006 (money and the ledger identity); the seam files `src/modules/seats/hold.ts` and `src/modules/promos/redeem.ts` with fixed signatures; the order inserts in `orders/create.ts` and `orders/inventory.ts` moved to the new money columns (the forced lines only).
- Lane orders (main builder): the order body (`promo_code`, seated lines), pricing on creation through `src/shared/pricing.ts`, the promo and seat seams in creation, payment, expiry, cancel and the waitlist, the idempotency hash, the free branch on `total_cents == 0`, and holder-only codes in order reads.
- The other lanes fill their own modules and call sites as listed above. A lane that needs a change outside its Owns line writes `tasks/<lane>.needs.md`.

## Clauses to turn green
- Promo codes: C-684 to C-743 (lanes promos and orders).
- Fees and tax: C-744 to C-781, including C-764, C-765, C-776, C-778, C-781 (lanes orders, money, events).
- Reserved seats: C-782 to C-827, including C-827 (lanes seats, orders, events, door).
- Transfers: C-828 to C-865 (lanes transfers, orders for C-856 to C-858).
- New webhook type and error codes: C-866 to C-874.

## Clauses that must stay green
- Every other active clause. The ones this twist touches most: order creation, idempotency, payment, expiry and cancel (C-287 to C-358), no oversell and the concurrency clauses, tickets and `GET /api/me/tickets` (C-302 to C-304, C-359 to C-363), refunds (C-377 to C-391, C-559 to C-564), the ledger (C-392, C-394, C-397 to C-400, C-402) and its lead scope (C-649, C-650, C-679), event cancel (C-277 to C-279), the waitlist (C-405 to C-418), check-in (C-424 to C-426, C-447, C-448), attendees and CSV (C-427 to C-471), webhooks (C-498 to C-520), the Addendum A teams policy on every org route, and the whole `tests/conformance/tenancy/` suite.
- With every new field at its default (fee 0, tax 0, no code, unseated, never transferred) every v1 and v2 response is unchanged except for the added fields. Tests that name only a superseded id warn on purpose until the test writer rewrites them (`retired_tags_at_most` = 33 at intake).

## Tests the lead asks for (test writers)
- Tenancy (testwritersec, top risk): after a transfer, the new code appears only to the new holder (`GET /api/tickets/{id}`, `GET /api/me/tickets`, their order views if they are also a buyer) and to org owners and staff through check-in; never to the buyer (order detail, my orders), the previous holder, the transfer response, another org's staff, a staff member in a team that does not cover the event, attendee lists, CSV or webhooks. Email case variants on both sides. Promo routes through the Addendum A matrix.
- Races: transfer vs check-in with the old code, transfer vs refund, transfer vs transfer; N users with one code of `max_redemptions` k (exactly k orders); one user firing the same code N times with different keys (exactly one); overlapping seat requests (each seat sold once, no 500); concurrent buy and refund with fees and tax (ledger identity).
- Money: tax half-up at the .5 boundary, percent floor, amount capped at price, fee not discounted, price 0 with a fee is pending, total 0 by promo is paid, refund keeps fees, event cancel returns fees, `fees_cents` and `tax_cents` in the summary after each.
