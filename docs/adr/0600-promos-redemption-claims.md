# 0600. Promo redemptions: one claim row per (code, user) plus a counter checked in one conditional UPDATE

## Status
Accepted, 2026-12-05. Trigger: Addendum B, section 1 (promo codes).

## Context
"`max_redemptions` must never be exceeded, and a user must never redeem a code twice, even when many orders with the same code arrive at once." A redemption counts from order creation and is released when a pending order dies, never by a refund.

## Decision
- `promo_redemptions` has `PRIMARY KEY (promo_code_id, user_id)`: the second claim by a user is an `INSERT ... ON CONFLICT DO NOTHING` that inserts nothing, so it is 409 `promo_code_already_used` whatever the timing.
- `promo_codes.redeemed` is a counter (ADR 0002 pattern). The claim raises it with `UPDATE ... WHERE max_redemptions IS NULL OR redeemed < max_redemptions`; no row updated is 409 `promo_code_exhausted`. `CHECK (redeemed <= max_redemptions)` is the backstop.
- Order creation locks the promo row `FOR NO KEY UPDATE` after the ticket type rows, so claims on one code serialise and a PATCH lowering `max_redemptions` (which takes the same lock and compares against `redeemed`) never races a claim.
- Release deletes the dead orders' claim rows and lowers each counter by the rows it actually deleted, promo rows locked in id order first, so calling it twice for an order changes nothing.
- A code the buyer types is checked against the code format before it reaches SQL: anything that could never be a code is `invalid_promo_code` with the same message, and a NUL byte never reaches Postgres.
- `dueRedemptionOrders` lists pending orders past `expires_at` still holding a claim on a code, so order creation can expire them with its own due holds (ticket types first, then the promo row) instead of answering `promo_code_exhausted` or `promo_code_already_used` from a hold the sweeper has not released yet.

## Alternatives rejected
- Counting `promo_redemptions` rows on each order: needs SERIALIZABLE or a lock anyway, and is slower than one row read.
- Releasing a stale claim from inside `claimRedemption`: it would lock an order row after the promo row, the reverse of the expiry path (order, ticket types, promo), and deadlock.

## Consequences
`redemptions` in responses is the counter. Every path that ends a pending order must call `releaseHolds` (which calls `releaseRedemptions`) or `releaseRedemptions` directly in the same transaction.

## Held by
`tests/db/promos/redeem.test.ts` (30 claims at max 5 end with 5; 10 claims by one user end with 1; releases racing claims), `tests/db/promos/routes.test.ts`, `db/migrations/003_addendum_b.sql` (`promo_codes_redeemed_within_max`).
