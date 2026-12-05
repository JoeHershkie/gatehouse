# Architecture

Gatehouse is one Node 24 process (Fastify 5, TypeScript run directly with no build step) in front of one Postgres 18 database. All state, including the webhook queue, lives in Postgres, so a restart loses nothing and every concurrency rule is a row lock or a constraint. Why this stack: [ADR 0001](adr/0001-lead-stack.md).

## Context

```mermaid
C4Context
  Person(client, "API client", "Organiser, staff or attendee; the graders' test suite")
  System(gh, "Gatehouse API", "Multi-tenant event ticketing")
  System_Ext(recv, "Webhook receiver", "An org's HTTPS endpoint")
  Rel(client, gh, "JSON over HTTP, Bearer token", "port 8080, /api")
  Rel(gh, recv, "Signed POST, retried with backoff")
```

## Containers

```mermaid
C4Container
  Person(client, "API client")
  System_Boundary(compose, "docker compose up") {
    Container(app, "app", "Node 24, Fastify 5", "HTTP API on 8080, expiry sweeper, webhook outbox worker")
    ContainerDb(db, "db", "Postgres 18", "All state, append-only ledger, webhook outbox")
    Container(migrate, "migrate", "Node 24, one-shot", "Applies db/migrations/*.sql, then exits")
    Container(secrets, "secrets", "one-shot", "Generates the database passwords into volumes on first boot")
  }
  System_Ext(recv, "Webhook receiver")
  Rel(client, app, "HTTP")
  Rel(app, db, "SQL, pg pool")
  Rel(migrate, db, "DDL")
  Rel(app, recv, "HTTPS POST")
```

`docker-compose.yml` orders the start: `secrets` writes two random passwords once into named volumes (one for the database superuser, which only `migrate` sees, and one for the app's role), so nothing secret is committed and nothing needs exporting; `db` becomes healthy; `migrate` applies the schema, creates the `gatehouse_app` role and grants it only what the app needs (the ledger is select and insert only), then exits; `app` starts as that role and serves `GET /api/health`. Every service has a healthcheck. `app` and `migrate` run as the non-root `node` user on a read-only filesystem with every capability dropped, from a runtime image without npm ([ADR 0004](adr/0004-lead-least-privilege-runtime.md)).

## Components

Each dangerous capability has one owner module. Modules are discovered by folder: `src/app.ts` imports every `src/modules/<name>/index.ts`, so adding a feature never edits a shared route list.

| Module | Owns |
|---|---|
| `src/modules/identity/` | Users, password hashing, login lockout, tokens, orgs, memberships, the last-owner rule |
| `src/modules/events/` | Events, DST-correct local times, ticket types, publishing, public event routes |
| `src/modules/orders/` | Order creation (priced per ticket with promo codes and seats, [ADR 0201](adr/0201-orders-addendum-b.md)), idempotency, mock payments, expiry sweeper, cancellation, waitlist and promotion (`releaseUnits` in `src/modules/orders/inventory.ts`) |
| `src/modules/promos/` | Promo code routes and redemption claims: one per buyer, never past the limit, released only when a pending order dies (`src/modules/promos/redeem.ts`, [ADR 0600](adr/0600-promos-redemption-claims.md)) |
| `src/modules/seats/` | Seat rows of seated ticket types, every hold and release (`src/modules/seats/hold.ts`), the public seat map ([ADR 0650](adr/0650-seats-seat-rows-and-lock-order.md)) |
| `src/modules/money/` | Refunds (price and tax paid back per ticket; an event cancel adds the fee), the ledger and its summary with fees and tax, event cancellation ([ADR 0253](adr/0253-money-fees-tax-refunds.md)) |
| `src/modules/transfers/` | The holder-only ticket read and transfer, decided by one conditional update against check-in, refund and other transfers ([ADR 0700](adr/0700-transfers-one-conditional-update.md)) |
| `src/modules/door/` | Check-in, attendee list and search, CSV import and export, cover images |
| `src/modules/teams/` | Teams (Addendum A): the seven team routes, depth and cycle rules (`tree.ts`), the lead limits on adding and removing members ([ADR 0151](adr/0151-events-teams-module.md)) |
| `src/modules/webhooks/` | Webhook registration, the SSRF guard, the outbox delivery worker, delivery history |

Shared seams in `src/shared/`, used by every module:

| File | What it guarantees |
|---|---|
| `src/shared/route.ts`, `src/shared/public-routes.ts` | Every route declares `auth`. A route that is not `public` authenticates before its body is read; a `public` route missing from the allowlist stops the app from starting ([ADR 0003](adr/0003-lead-default-deny-and-precedence.md)). |
| `src/shared/auth.ts` | Bearer tokens are 32 random bytes; only their SHA-256 is stored, with a 24-hour expiry and a revocation time. |
| `src/shared/access.ts` | The one access policy. `orgAccess` builds, once per request, the caller's role, their teams, the events they cover and the events they lead; routes decide only through its functions (`requireVisibleEvent`, `visibleEventsSql`, `ledEventsSql`, `requireRefundRight`, `requireOwnerOrLead`, `managesTeam`, `mayMoveEvent`). A non-member and an event the caller cannot see are both 404; list filters are conditions inside the SQL, never a filter after it ([ADR 0005](adr/0005-lead-teams-access-policy.md)). |
| `src/shared/errors.ts` | The one error body, `{"error": {"code", "message"}}`, with the spec's codes only. |
| `src/shared/validate.ts` | `parse()` runs inside handlers after the 404 and 403 checks, which gives the spec's 401, 404, 403, 400, 409 order. |
| `src/shared/pagination.ts` | Opaque cursors, signed with a key generated at first boot and bound to the list that issued them. |
| `src/shared/serialize.ts` | The only place response and webhook shapes are built; password hashes, tokens and webhook-bound ticket codes never leave through it. |
| `src/shared/pricing.ts` | The one place money is computed: per-ticket discount, fee and tax (integer cents, tax halves up), order sums and refund amounts. |
| `src/shared/outbox.ts` | `enqueueWebhookEvent` writes one delivery row per subscribed webhook inside the caller's transaction. |

## Module map

The real import graph of `src/`, read from the `import` lines on this commit. Arrows point from importer to imported. It has no cycles. Modules import each other only through the seam files named on the arrows, and lint enforces it (a module may import `src/shared/`, its own folder and the documented seams; `src/shared/` imports no module); everything else a module needs comes from `src/shared/`. `src/app.ts` imports no module directly: it loads every `src/modules/<name>/index.ts` it finds.

```mermaid
flowchart TB
  app["src/app.ts<br/>(loads modules by folder)"]
  subgraph modules ["src/modules"]
    identity
    teams
    events
    seats
    promos
    orders
    money
    transfers
    door
    webhooks
  end
  subgraph shared ["src/shared (seams)"]
    route["route.ts + public-routes.ts<br/>default-deny routing"]
    access["access.ts<br/>the one access policy"]
    validate["validate.ts"]
    serialize["serialize.ts<br/>every response shape"]
    pricing["pricing.ts<br/>all money arithmetic"]
    outbox["outbox.ts<br/>webhook enqueue"]
    base["db, errors, ids, types, time,<br/>pagination, config, auth"]
  end
  app -.->|discovers| modules
  app --> route
  events -->|seats/hold.ts| seats
  events -->|teams/store.ts| teams
  orders -->|promos/redeem.ts| promos
  orders -->|seats/hold.ts| seats
  money -->|orders/inventory.ts| orders
  money -->|seats/hold.ts| seats
  promos -->|events/schemas.ts| events
  transfers -->|identity/schemas.ts| identity
  modules --> route & serialize & base
  identity & teams & events & promos & orders & money & door & webhooks --> access
  identity & teams & events & promos & orders & money & door & webhooks & transfers --> validate
  orders & money & promos --> pricing
  orders & money & door & transfers --> outbox
  access & route & outbox --> base
```

`seats/hold.ts` is the only writer of seat rows, `promos/redeem.ts` the only writer of redemptions, and `orders/inventory.ts` (`releaseUnits`) the only path freed stock takes to the waitlist; other modules call them instead of writing those tables. `seats` and `transfers` read access through their routes' own holder and public checks, so they do not import `access.ts`.

## Data model

Generated from `db/migrations/` (`001_schema.sql`, then `002_teams.sql` for Addendum A and `003_addendum_b.sql` for Addendum B; columns `seq`, used for ordering and cursors, are left out). `004_created_at_insert_time.sql` changes no shape: it makes every `created_at` default to the moment the row is inserted (`clock_timestamp()`), so a list in `seq` order is also in `created_at` order when transactions overlap.

```mermaid
erDiagram
  users {
    text id PK
    text email
    text email_lower
    text name
    text password_hash
    timestamptz created_at
  }
  sessions {
    text token_hash PK
    text user_id FK
    timestamptz created_at
    timestamptz expires_at
    timestamptz revoked_at
  }
  login_failures {
    bigint id PK
    text email_lower
    timestamptz created_at
  }
  orgs {
    text id PK
    text name
    text slug
    timestamptz created_at
  }
  memberships {
    text org_id FK
    text user_id FK
    text role
    timestamptz created_at
  }
  events {
    text id PK
    text org_id FK
    text title
    text description
    text timezone
    text starts_at_local
    text ends_at_local
    timestamptz starts_at
    timestamptz ends_at
    text status
    text cover_content_type
    timestamptz created_at
    timestamptz updated_at
    text team_id FK
    integer tax_rate_bps
  }
  event_covers {
    text event_id PK,FK
    text content_type
    bytea bytes
    timestamptz updated_at
  }
  ticket_types {
    text id PK
    text event_id FK
    text name
    bigint price_cents
    integer quantity
    integer max_per_order
    timestamptz sales_start
    timestamptz sales_end
    integer reserved
    integer issued
    timestamptz created_at
    timestamptz updated_at
    bigint fee_cents
    boolean seated
  }
  orders {
    text id PK
    text user_id FK
    text event_id FK
    text org_id FK
    text status
    bigint total_cents
    timestamptz expires_at
    text card_last4
    text source
    timestamptz created_at
    timestamptz updated_at
    timestamptz paid_at
    bigint subtotal_cents
    bigint discount_cents
    bigint fees_cents
    bigint tax_cents
    text promo_code_id FK
    text promo_code
  }
  order_items {
    text order_id FK
    text ticket_type_id FK
    integer quantity
    bigint unit_price_cents
    bigint unit_discount_cents
    bigint unit_fee_cents
    bigint unit_tax_cents
    text seats
  }
  idempotency_keys {
    text user_id FK
    text scope
    text key
    text request_hash
    integer response_status
    jsonb response_body
    timestamptz created_at
  }
  tickets {
    text id PK
    text order_id FK
    text ticket_type_id FK
    text event_id FK
    text org_id FK
    text holder_email
    text holder_name
    text code
    text status
    bigint price_cents
    timestamptz checked_in_at
    timestamptz created_at
    bigint price_paid_cents
    bigint fee_cents
    bigint tax_cents
    bigint refunded_cents
    text seat
    integer transfer_count
  }
  waitlist_entries {
    text ticket_type_id FK
    text user_id FK
    timestamptz created_at
  }
  refunds {
    text id PK
    text org_id FK
    text order_id FK
    bigint amount_cents
    text reason
    timestamptz created_at
  }
  refund_tickets {
    text ticket_id PK,FK
    text refund_id FK
  }
  ledger_entries {
    text id PK
    text org_id FK
    text order_id FK
    text type
    bigint amount_cents
    timestamptz created_at
  }
  webhooks {
    text id PK
    text org_id FK
    text url
    text_array event_types
    text secret
    timestamptz created_at
    text lead_user_id FK
  }
  webhook_deliveries {
    text id PK
    text event_id
    text webhook_id FK
    text org_id FK
    text type
    jsonb payload
    timestamptz created_at
    text state
    integer attempts
    timestamptz next_attempt_at
    timestamptz locked_until
  }
  webhook_attempts {
    text id PK
    text delivery_id FK
    text webhook_id FK
    integer attempt
    integer status_code
    timestamptz created_at
  }
  teams {
    text id PK
    text org_id FK
    text name
    text parent_team_id FK
    integer depth
    timestamptz created_at
  }
  team_memberships {
    text team_id FK
    text org_id
    text user_id FK
    text role
    timestamptz created_at
  }
  promo_codes {
    text id PK
    text event_id FK
    text org_id FK
    text code
    text discount_type
    bigint discount_value
    integer max_redemptions
    text_array ticket_type_ids
    timestamptz starts_at
    timestamptz ends_at
    boolean active
    integer redeemed
    timestamptz created_at
    timestamptz updated_at
  }
  promo_redemptions {
    text promo_code_id FK
    text user_id FK
    text order_id FK
    timestamptz created_at
  }
  seats {
    bigint id PK
    text ticket_type_id FK
    text label
    text status
    text order_id FK
  }
  users ||--o{ sessions : "user_id"
  orgs ||--o{ memberships : "org_id"
  users ||--o{ memberships : "user_id"
  orgs ||--o{ events : "org_id"
  events ||--o{ event_covers : "event_id"
  events ||--o{ ticket_types : "event_id"
  users ||--o{ orders : "user_id"
  events ||--o{ orders : "event_id"
  orgs ||--o{ orders : "org_id"
  orders ||--o{ order_items : "order_id"
  ticket_types ||--o{ order_items : "ticket_type_id"
  users ||--o{ idempotency_keys : "user_id"
  orders ||--o{ tickets : "order_id"
  ticket_types ||--o{ tickets : "ticket_type_id"
  events ||--o{ tickets : "event_id"
  orgs ||--o{ tickets : "org_id"
  ticket_types ||--o{ waitlist_entries : "ticket_type_id"
  users ||--o{ waitlist_entries : "user_id"
  orgs ||--o{ refunds : "org_id"
  orders ||--o{ refunds : "order_id"
  tickets ||--o{ refund_tickets : "ticket_id"
  refunds ||--o{ refund_tickets : "refund_id"
  orgs ||--o{ ledger_entries : "org_id"
  orders ||--o{ ledger_entries : "order_id"
  orgs ||--o{ webhooks : "org_id"
  webhooks ||--o{ webhook_deliveries : "webhook_id"
  orgs ||--o{ webhook_deliveries : "org_id"
  webhook_deliveries ||--o{ webhook_attempts : "delivery_id"
  webhooks ||--o{ webhook_attempts : "webhook_id"
  orgs ||--o{ teams : "org_id"
  teams ||--o{ teams : "parent_team_id"
  teams ||--o{ team_memberships : "team_id"
  memberships ||--o{ team_memberships : "user_id"
  users ||--o{ webhooks : "lead_user_id"
  teams ||--o{ events : "team_id"
  events ||--o{ promo_codes : "event_id"
  orgs ||--o{ promo_codes : "org_id"
  promo_codes ||--o{ promo_redemptions : "promo_code_id"
  users ||--o{ promo_redemptions : "user_id"
  orders ||--o{ promo_redemptions : "order_id"
  ticket_types ||--o{ seats : "ticket_type_id"
  orders ||--o{ seats : "order_id"
  promo_codes ||--o{ orders : "promo_code_id"
```

Constraints that hold the spec's invariants in the database itself:

| Invariant | Where |
|---|---|
| No ticket type is ever oversold | `ticket_types_no_oversell`: `reserved + issued <= quantity` ([ADR 0002](adr/0002-lead-inventory-counters.md)) |
| Paying twice never charges twice | Unique index `ledger_one_payment_per_order` |
| The ledger is append-only | Triggers `ledger_no_update` and `ledger_no_truncate` raise on update, delete and truncate |
| One logical webhook delivery per action and webhook | `UNIQUE (webhook_id, event_id)` on `webhook_deliveries` |
| A refund never covers a ticket twice | `refund_tickets.ticket_id` is a primary key |
| An idempotency key does its work once | Primary key `(user_id, scope, key)` on `idempotency_keys`, inserted in the same transaction as the work |
| Emails are unique ignoring case | `users.email_lower`, a generated unique column |
| Teams nest at most 5 levels | `teams.depth` with `CHECK (depth BETWEEN 1 AND 5)` and `teams_root_depth` |
| A team, its parent, its events and its members all belong to one org | Composite foreign keys on `(org_id, team_id)`: `teams_parent_same_org`, `events_team_same_org`, `team_memberships_team` |
| Only org members join teams, and leaving the org leaves every team | `team_memberships_org_member` references `memberships` with `ON DELETE CASCADE` |
| A team with events cannot be deleted | `events_team_same_org` has no cascade, so the delete fails |
| A buyer uses a promo code once | `promo_redemptions` primary key `(promo_code_id, user_id)` |
| A promo code is never redeemed past its limit | `promo_codes_redeemed_within_max`: `redeemed <= max_redemptions` |
| An order's money adds up | `orders_money_identity`: `total = subtotal - discount + fees + tax` |
| A seat is never sold twice | `tickets_one_live_seat`, a unique index on the type and label of live tickets; `seats_taken_by_order` ties a seat's status to its order |
| Seat labels are unique in a type ignoring case | `seats_label_unique` on `(ticket_type_id, lower(label))` |
| A ticket moves at most 3 times | `tickets_transfer_limit`: `transfer_count BETWEEN 0 AND 3` |
| Only a void ticket has a refund | `tickets_refund_bounded` |

## Request flow

The hottest and most expensive path is `POST /api/events/{eventId}/orders`: the spec scores overselling as the costliest bug and measures its p95 under 50 clients.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as app (orders module)
  participant P as Postgres
  C->>A: POST /orders, Bearer token, Idempotency-Key
  A->>P: look up token hash (401 if missing, expired or revoked)
  A->>P: BEGIN, SET synchronous_commit = off
  A->>P: INSERT idempotency_keys ON CONFLICT DO NOTHING
  Note over A,P: a concurrent request with the same key blocks here, then replays or gets 409 idempotency_conflict
  A->>P: SELECT event FOR SHARE (waits for a running cancellation)
  A->>P: INSERT orders, order_items, outbox row, stored response
  A->>P: one message: UPDATE ticket_types SET reserved (or issued, if free) + n; COMMIT
  alt the CHECK ticket_types_no_oversell fails
    P-->>A: whole transaction aborted, idempotency row included
    A-->>C: 409 sold_out
  else
    A-->>C: 201 {order, tickets: []}
  end
```

Inventory is taken in the last statement, sent in the same message as `COMMIT`, so the ticket type row lock is held only inside Postgres and never across a network round trip or a WAL flush. When stock runs out, the `ticket_types_no_oversell` CHECK rejects the update and the whole order rolls back, so an oversell is impossible by construction rather than by a check in code. That message carries no client input: only the server-generated order id, checked against the UUID format. Pending holds commit with `synchronous_commit = off`; payments, refunds and cancellations stay synchronous. Measured on local Docker with 50 clients on one ticket type, this took order creation from 23 orders/s at a p95 of 7,992 ms (lock, check and write in app code) to 451 orders/s at 237 ms ([ADR 0200](adr/0200-orders-locking-idempotency-expiry.md)).

Every other path that moves inventory (pay, cancel, expiry, refund, waitlist join and promotion, event cancellation) locks in one order: the event row, then order rows, then ticket type rows in id order, all with `FOR NO KEY UPDATE` (event creation-side paths take the event `FOR SHARE`). One lock order means they queue instead of deadlocking, and `FOR NO KEY UPDATE` does not block the key-share locks that inserting child rows takes. Freed units go through the waitlist first: each one promotes the first person in line to a pending one-ticket order while the ticket type row is still locked ([ADR 0250](adr/0250-money-locking-and-check-order.md)). Addendum B extends the same order: an order with a promo code or seats locks its ticket types, then the promo code row, then seats in label order, so claims on one code or one seat queue instead of racing ([ADR 0201](adr/0201-orders-addendum-b.md), [ADR 0600](adr/0600-promos-redemption-claims.md), [ADR 0650](adr/0650-seats-seat-rows-and-lock-order.md)). A plain quantity order keeps the fast path above.

## Trade-offs

| Choice | Cost | Record |
|---|---|---|
| Plain SQL through `pg`, no ORM | More SQL to write; in exchange every lock and constraint is visible | [ADR 0001](adr/0001-lead-stack.md) |
| Inventory counters on the ticket type row | Every inventory change must take the row lock; `remaining` costs one subtraction | [ADR 0002](adr/0002-lead-inventory-counters.md) |
| Validation inside handlers, not by the framework | Each handler calls `parse()` itself; the error order the spec demands needs the database first | [ADR 0003](adr/0003-lead-default-deny-and-precedence.md) |
| Webhook outbox in Postgres, no message broker | The worker polls a table; one fewer service to boot and nothing lost on restart | [ADR 0350](adr/0350-webhooks-delivery-and-ssrf.md) |
| Order creation takes stock in the same message as `COMMIT`, with the CHECK as the mechanism | One hand-built SQL message on the hot path; in exchange p95 fell from about 8 s to 237 ms under 50 clients | [ADR 0200](adr/0200-orders-locking-idempotency-expiry.md) |
| Own DST resolution instead of the date library's | More code; the library moves a skipped time forward and picks the later of two repeated times, both against the spec | [ADR 0150](adr/0150-events-local-time-resolution.md) |
| One access policy object per request for teams, not per-route role checks | Every org-scoped route had to move onto it in one change; in exchange "covers" and "leads" are computed in one place and every list is filtered in SQL | [ADR 0005](adr/0005-lead-teams-access-policy.md) |
| One row per seat beside the inventory counters | Two records of the same stock kept in step by one module; in exchange the counters still decide how many and the seat rows decide which | [ADR 0650](adr/0650-seats-seat-rows-and-lock-order.md) |
| A transfer is one conditional `UPDATE`, not a lock and a check | The reason for a refusal is found by a second read; in exchange the races with check-in, refund and another transfer are decided by Postgres re-checking the row | [ADR 0700](adr/0700-transfers-one-conditional-update.md) |
| Ledger fees and tax computed from orders and refunds, not stored per entry | The summary query joins three sources; in exchange the ledger rows keep their v1 shape | [ADR 0253](adr/0253-money-fees-tax-refunds.md) |
| The idempotency claim (insert the key, replay or 409 on a repeat, store the response) is written twice, in `src/modules/orders/create.ts` and `src/modules/money/refunds.ts`, not shared | Two copies of the same steps to keep in step; in exchange the order copy stays inside the hand-built transaction on the oversell hot path, which takes stock in the same message as `COMMIT`, and no shared helper can change that path's statements or lock timing | [ADR 0200](adr/0200-orders-locking-idempotency-expiry.md) |
| Scrypt from Node's standard library | Hashing runs on the libuv thread pool, which bounds concurrent logins | [ADR 0100](adr/0100-identity-passwords-and-lockout.md) |
