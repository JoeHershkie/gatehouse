# Lane promos: requests to other owners

## For lane orders (`src/modules/orders/create.ts`), via the lead
1. Reclaim claims held by due orders before the promo lock. A pending order past `expires_at` that the sweeper has not expired yet still holds its `promo_redemptions` row and its share of `redeemed`, so for up to one sweep interval a new order gets 409 `promo_code_exhausted` (or `promo_code_already_used` for the same buyer) when the spec says the redemption is already released. `reclaimDueHolds` only reclaims due orders that share a ticket type with the new order. Ask: when the body has a `promo_code`, add the ids from `dueRedemptionOrders(c, event.id, promo_code)` (new export in `src/modules/promos/redeem.ts`, takes no locks) to the due orders that `reclaimDueHolds` locks (`FOR NO KEY UPDATE OF o SKIP LOCKED`) and expires, before `findUsablePromo`. The lock order stays: ticket types (including those of the reclaimed orders), then the promo row.
2. The promo calls themselves, as `tasks/orders.md` says: `findUsablePromo` after the ticket type locks, `claimRedemption` after the order insert. `findUsablePromo` now returns `invalid_promo_code` without a query for any string that could never be a code, so the caller may pass any string.

## For lane money (`src/modules/money/cancel.ts`), via the lead
3. Event cancel turns pending orders into `cancelled`/`expired` but does not call `releaseRedemptions(client, pendingIds)`, so their claims stay counted in `redemptions` (the ambiguity reading "Released when a pending order dies (... event cancel of a pending order)"). Ask: call it after the ticket type locks, with `pendingIds`. It is idempotent.

## Assumptions written down (no spec change asked)
- `code` letters are ASCII letters: "letters, digits and hyphens", matching the stored format `^[A-Z0-9-]{4,32}$`.
- `ticket_type_ids: null` on create is read as omitted (every type).
- `discount_value` for `amount` has no upper bound in the spec; it is capped at 2^53 - 1 so it stays an exact integer. `max_redemptions` is capped at 2,147,483,647 (the column is `integer`).
- PATCH of a promo checks, in order: 404 (org, event, promo of this event), 400 (body: unknown key, `{}`, types, `ends_at` not after the stored `starts_at`), 409 `event_cancelled`, 409 `max_redemptions_below_used`.
