# Gatehouse external contract

The interface the hidden suite sees. `SPEC.md` is the authority for every route, status, error code and rule; this file adds only what the spec leaves to us: the JSON shape of each object, and the readings chosen in `ambiguities.md`. Test writers and builders both work from it. Clause ids are in `clauses.json` (section names match SPEC.md headings).

## Runtime
- `docker compose up` from the repo root, no other step. API on `http://localhost:8080`, every route under `/api`. `GET /api/health` returns `200 {"status":"ok"}` once ready.
- Env, defaults in `docker-compose.yml`: `ORDER_HOLD_SECONDS=600`, `WEBHOOK_RETRY_BASE_SECONDS=2`, `WEBHOOK_ALLOWED_HOSTS=` (empty). Each is read as `${VAR:-default}`, so the graders can override it.
- The OpenAPI document is served at `GET /openapi.json` (outside `/api`, public).
- Errors: `{"error": {"code": "<code>", "message": "<text>"}}` for every non-2xx, codes exactly as SPEC.md lists. Precedence 401, 404, 403, 400, 409: authentication runs before the body is parsed or validated; handlers check existence and membership (404), then role (403), then validate the body (400), then state (409).
- Public routes (no token needed, and an `Authorization` header is ignored there): `GET /api/health`, `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/events`, `GET /api/events/{eventId}`, `GET /api/events/{eventId}/cover`. Every other route returns 401 `unauthenticated` without a valid token.
- JSON bodies over 1 MB: 413 `payload_too_large`. Malformed JSON, a non-JSON body on a JSON route, wrong types and missing fields: 400 `validation_error`. Unknown fields are ignored. Numbers are never coerced from strings.
- IDs are random UUID strings. Timestamps are ISO 8601 UTC with `Z` and milliseconds, e.g. `2027-03-14T14:00:00.000Z`. Money is integer cents.
- Lists: `?limit=` (default 50, max 100, values over 100 treated as 100, under 1 or non-integer 400) and `?cursor=` (opaque, signed, bound to the list that issued it; anything else 400). Response `{"items": [...], "next_cursor": "<string>" | null}`, oldest first.

## Objects
Every response and webhook uses exactly these shapes (`src/shared/serialize.ts`).

| Object | Fields |
|---|---|
| user | `id`, `email`, `name`, `created_at` (never a password hash or token) |
| org | `id`, `name`, `slug`, `created_at`; in `GET /api/orgs` items also carry `role` |
| member | `{user, role}` |
| event | `id`, `org_id`, `title`, `description`, `timezone`, `starts_at_local`, `ends_at_local` (`YYYY-MM-DDTHH:mm`), `starts_at`, `ends_at` (UTC), `status`, `cover_url` (`/api/events/{id}/cover` or null), `created_at`, `updated_at` |
| ticket_type | `id`, `event_id`, `name`, `price_cents`, `quantity`, `max_per_order`, `sales_start`, `sales_end` (UTC or null), `remaining`, `created_at`, `updated_at` |
| order | `id`, `user_id`, `event_id`, `org_id`, `status`, `items: [{ticket_type_id, quantity, unit_price_cents}]`, `total_cents`, `expires_at` (null for orders created paid), `card_last4` (null until paid), `paid_at`, `created_at`, `updated_at` |
| ticket | `id`, `order_id` (null for imported tickets), `ticket_type_id`, `event_id`, `holder_email`, `holder_name`, `status`, `price_cents`, `checked_in_at`, `created_at`, and `code` only for the buyer or holder (order responses, `GET /api/me/tickets`) and the check-in response |
| refund | `id`, `order_id`, `amount_cents`, `ticket_ids`, `created_at` |
| ledger entry | `id`, `org_id`, `order_id`, `type`, `amount_cents`, `created_at`; the ledger response adds `summary: {gross_cents, refunded_cents, net_cents}` |
| webhook | `id`, `org_id`, `url`, `events`, `created_at`; `secret` appears once, beside it, in the create response |
| delivery attempt | `id`, `event_id` (the payload `id`), `type`, `attempt`, `status_code` (null without a response), `created_at` |

Response envelopes are as SPEC.md writes them: `{user, token}`, `{org}`, `{event, ticket_types}`, `{order, tickets}`, `{refund, order}`, `{ticket}`, `{position}`, `{imported, errors}`, `{cover_url}`, `{webhook, secret}`. `DELETE` routes and logout return 204 with no body.

## Readings chosen where the spec is silent (from ambiguities.md)
- Login lockout: after 10 failed logins for an email inside 60 s, the 11th attempt returns 429, even with the right password.
- Pending orders return `tickets: []`; tickets are issued on payment. Free orders are created `paid` with tickets and `expires_at: null`, and fire `order.paid`.
- `Idempotency-Key` is required on refunds too, with the order rules. A non-2xx response never uses up a key.
- Cancelling an event writes one `refund` ledger entry and one `order.refunded` per affected paid order; those orders end `refunded`.
- `holder_name` is the buyer's name for bought tickets and the CSV name for imported ones; `?q=` matches it or `holder_email`.
- `GET /api/me/tickets` matches `holder_email` case-insensitively.
- CSV export quotes every cell and prefixes a cell starting with `=`, `+`, `-`, `@`, tab or carriage return with `'`.
- Webhook delivery body `{"id","type","created_at","data"}`; `data` is `{"order": order}` for `order.paid`, `order.refunded` and `waitlist.promoted`, `{"ticket": ticket}` (no code) for `ticket.checked_in`, `{"event": event}` for `event.cancelled`.

## Twist 1: Addendum A, Teams (spec v2, 12:59 PM ET)

Clauses C-572 to C-683 (C-668 to C-683 replace v1 permission clauses); readings B1 to B8 and the "Decided without asking" list under "Addendum A" in `ambiguities.md`. Kinds (big-twists.md): data model change and auth model change. Tag `pre-twist-1` is the last commit before it.

### Routes (all `auth: "user"`, none public)
| Method and path | Who | Body | Success |
|---|---|---|---|
| `POST /api/orgs/{orgId}/teams` | owner (root or child); lead of the parent or an ancestor (child only) | `name`, `parent_team_id` (optional, null = root) | `201 {team}` |
| `GET /api/orgs/{orgId}/teams` | any member | | `200` list of `team` |
| `PATCH /api/orgs/{orgId}/teams/{teamId}` | owner | `name` and/or `parent_team_id` (null = make root) | `200 {team}` |
| `DELETE /api/orgs/{orgId}/teams/{teamId}` | owner | | `204`; 409 `team_not_empty` with child teams or events of any status |
| `GET /api/orgs/{orgId}/teams/{teamId}/members` | any member | | `200` list of `{user, role}` |
| `POST /api/orgs/{orgId}/teams/{teamId}/members` | owner; lead of the team or an ancestor (target already in a team of that subtree) | `user_id`, `role` (`lead` or `member`) | `201 {team_id, user, role}` |
| `DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}` | owner; lead of the team or an ancestor (not the user's last team in the org) | | `204` |

Events: `team_id` (string or null) on `POST` and `PATCH /api/orgs/{orgId}/events[/{eventId}]`.

### Objects
| Object | Fields |
|---|---|
| team | `id`, `org_id`, `name` (1 to 200 characters, not unique), `parent_team_id` (null for a root), `created_at` |
| team member | `{user, role}` (`role` is `lead` or `member`); the add response is `{team_id, user, role}` |
| event | v1 fields plus `team_id` (null = no team), on every route and in webhook payloads |
| webhook | unchanged shape; a webhook created by a staff lead belongs to them (stored, not returned) |

### Error codes
`team_too_deep` and `team_cycle` (400), `team_not_empty` (409); `already_member` (409) also for team membership. All in `src/shared/errors.ts` `ERROR_STATUS`.

### The access policy (one owner module: `src/shared/access.ts`)
Every org-scoped route asks the policy, never `memberships` or `team_memberships` directly. A thing the caller cannot see is 404; a thing they can see but not do is 403.
- Caller classes: owner; staff in no team (S); staff in at least one team (T); a lead is T with `lead` in at least one team.
- Sees an event: owner and S always; T when they cover it (no team, or its team in the subtree of one of their teams). Everything inside an event (orders, tickets, check-in, attendees, CSV, cover) follows the event. A buyer always sees their own orders and tickets (rule 9).
- Event actions on a visible event: view, manage (edit, publish, ticket types, check-in, attendees, CSV, cover): owner, S, T. Cancel: owner only (403). Refund: owner, or a lead who leads the event (403 otherwise).
- Org actions: members (add, change, remove) owner only; ledger and webhooks: owner (whole org), or a lead (scoped to events they lead, and to their own webhooks); anyone else 403.
- Teams: list and member lists any member; create root, rename, move, delete owner only; create child, add and remove members: owner, or a lead of the team or an ancestor, with the first-team and last-team limits (403).
- Event `team_id`: on create, owner and S any team of the org; T a team they cover or null (403 otherwise). Changing it: owner, or a lead of both the current and the new team; never to null for a lead; anyone else who sees the event 403.
- Lists (org events, org orders, ledger) carry the same rule as a filter in the query, from the policy, never a filter after the query.
- Webhook fan-out: owner-created webhooks get every subscribed event; a lead's webhook gets one only if its lead leads the event when the action commits (outbox row in the same transaction).

### Schema (`db/migrations/002_teams.sql`, never an edit to 001)
`teams` (org-scoped, `parent_team_id` same-org foreign key, `depth` 1 to 5 checked), `team_memberships` (foreign keys to the team and to the org membership, both `ON DELETE CASCADE`, so leaving the org or deleting a team removes memberships and a non-member can never join), `events.team_id` (same-org foreign key, restrict on delete, so a team with events cannot be deleted), `webhooks.lead_user_id` (null = org-wide). Team tree, team membership and event team changes for one org serialise on the org row (`FOR NO KEY UPDATE`).

## Twist 2: Addendum B, promo codes, fees and tax, reserved seats, transfers (spec v3, 1:58 PM ET)

Clauses C-684 to C-874 (C-764, C-765, C-776, C-778, C-781, C-827 replace C-419, C-571, C-380, C-396, C-401, C-471); readings D1 to D8 and "Decided without asking" under "Addendum B" in `ambiguities.md`. Kinds (big-twists.md): data model change, and a tenancy change (who sees a ticket code). Tag `pre-twist-2` is the last commit before it. Every new organiser route goes through the Addendum A policy (`orgAccess`, `requireVisibleEvent`): a staff member in teams gets 404 for an event they do not cover.

### Routes
| Method and path | Policy | Body | Success |
|---|---|---|---|
| `POST /api/orgs/{orgId}/events/{eventId}/promo-codes` | user; owner or staff who sees the event | `code`, `discount_type`, `discount_value`, `max_redemptions?`, `ticket_type_ids?`, `starts_at?`, `ends_at?`, `active?` | `201 {promo_code}` |
| `GET /api/orgs/{orgId}/events/{eventId}/promo-codes` | same | | `200` list of `promo_code` |
| `PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}` | same | `max_redemptions`, `ends_at`, `active` (any; anything else 400) | `200 {promo_code}` |
| `GET /api/events/{eventId}/ticket-types/{ttId}/seats` | public (published events; unseated type 404) | | `200` list of `{label, status}`, creation order |
| `POST /api/tickets/{ticketId}/transfer` | user; holder only (anyone else 404) | `to_email` | `200 {ticket}` (no `code`) |
| `GET /api/tickets/{ticketId}` | user; holder only (anyone else 404) | | `200 {ticket}` (with `code`) |

Changed bodies: `POST /api/events/{eventId}/orders` takes `promo_code?` and, per line, `seats: [label]` instead of `quantity` for a seated type. Ticket type create takes `fee_cents?` and either `quantity` or `seats` (exactly one); ticket type `PATCH` takes `fee_cents` (and 400 for `seats`/`quantity` on a seated type). Event create and `PATCH` take `tax_rate_bps?`.

### Objects (`src/shared/serialize.ts`)
| Object | Fields |
|---|---|
| promo_code | `id`, `event_id`, `code` (upper case), `discount_type`, `discount_value`, `max_redemptions` (null = unlimited), `ticket_type_ids` (`[]` = every type), `starts_at`, `ends_at`, `active`, `redemptions`, `created_at` |
| seat | `{label, status}` (`available`, `held`, `sold`) |
| event | v2 fields plus `tax_rate_bps` |
| ticket_type | v1 fields plus `fee_cents`, `seated`; `remaining` = available seats for a seated type |
| order | v1 fields plus `subtotal_cents`, `discount_cents`, `fees_cents`, `tax_cents`, `promo_code` (upper case or null); `total_cents = subtotal - discount + fees + tax`; each item adds `seats` (labels or null) |
| ticket | v1 fields plus `seat` (label or null), `price_paid_cents`, `fee_cents`, `tax_cents`, `refunded_cents` (0 unless void), `transfer_count`; `price_cents` stays the type's price before discount; `code` only when the caller is the holder (email, ignoring case), and in the check-in response |
| ledger summary | `{gross_cents, refunded_cents, net_cents, fees_cents, tax_cents}` |
| `ticket.transferred` data | `{ticket (no code), from_email, to_email}` |

### Error codes (`src/shared/errors.ts` `ERROR_STATUS`)
`invalid_promo_code` (400); `promo_code_taken`, `promo_code_exhausted`, `promo_code_already_used`, `max_redemptions_below_used`, `seat_unavailable`, `transfer_closed`, `transfer_limit_reached` (409). `ticket_void` and `ticket_checked_in` already exist.

### Money (ADR 0006, `src/shared/pricing.ts`)
One pure integer function prices a ticket: `discount = percent ? floor(price × value / 100) : min(value, price)` (eligible types only), `price_paid = price - discount`, `tax = floor(((price_paid + fee) × bps + 5000) / 10000)`. An order's money fields are sums over its tickets; the per-unit values are stored on `order_items` at creation and copied to each ticket at issue, never recomputed. Free means `total_cents = 0`. Refund pays `price_paid + tax` per ticket; event cancel pays `price_paid + fee + tax` per still-valid ticket. Ledger identity: `Σ payment entries = Σ total_cents of ever-paid orders` and `Σ refund entries = Σ tickets.refunded_cents`; the ledger is never updated.

### Schema (`db/migrations/003_addendum_b.sql`, never an edit to 001 or 002)
- `events.tax_rate_bps` (0 to 2,500), `ticket_types.fee_cents` (0 to 100,000,000), `ticket_types.seated`.
- `orders`: `subtotal_cents`, `discount_cents`, `fees_cents`, `tax_cents`, `promo_code_id`, with `CHECK (total_cents = subtotal_cents - discount_cents + fees_cents + tax_cents)`; old rows backfilled `subtotal_cents = total_cents`.
- `order_items`: `unit_discount_cents`, `unit_fee_cents`, `unit_tax_cents`, `seats text[]`.
- `tickets`: `price_paid_cents`, `fee_cents`, `tax_cents`, `refunded_cents` (0 unless void, at most what was paid), `seat`, `transfer_count` (0 to 3); a unique index on a seat of a type over non-void tickets.
- `seats` (`ticket_type_id`, `label`, unique `lower(label)` per type, `status`, `order_id`; `order_id` set exactly when not `available`).
- `promo_codes` (upper-case `code` unique per event, `redeemed` counter with `CHECK (redeemed >= 0 AND (max_redemptions IS NULL OR redeemed <= max_redemptions))`, ADR 0002 counter pattern) and `promo_redemptions` (`PRIMARY KEY (promo_code_id, user_id)`, `order_id` unique), a row held while its order is pending or paid.
- `webhook_deliveries.type` CHECK widened with `ticket.transferred`.

### Seams (signatures fixed by the lead; bodies owned by the named lane)
- `src/shared/pricing.ts` (lead): `priceTicket`, `sumOrderMoney`, `refundCents`.
- `src/modules/seats/hold.ts` (lane seats): `createSeats`, `holdSeats` (all or nothing, 409 `seat_unavailable`), `holdNextSeat` (waitlist), `sellOrderSeats`, `releaseOrderSeats`, `releaseTicketSeats`, `seatLabelsByType`.
- `src/modules/promos/redeem.ts` (lane promos): `findUsablePromo` (400 `invalid_promo_code`, locks the promo row `FOR NO KEY UPDATE` after the ticket type rows), `claimRedemption` (409 `promo_code_already_used`, then `promo_code_exhausted`), `releaseRedemptions` (called from `releaseHolds`, so every pending-order death releases).
- Lock order in one transaction: event row, ticket type rows by id, promo row, seat rows by `lower(label)`. An order with a promo code or a seated line therefore locks its ticket type rows (`FOR NO KEY UPDATE`, by id) before the promo row, instead of the plain order's single counter UPDATE (docs/adr/0201).
