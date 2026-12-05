# Harness Hackathon — Build Spec

Dec 5, 2026 · @Pierre

## Overview

You are building **Gatehouse**, the backend API for a multi-tenant event ticketing platform. Organizations create events and sell tickets, attendees buy them, and staff check people in at the door. There is no frontend: the API is what gets tested and scored.

**Time:** 10:45 AM to 7:00 PM ET on Saturday, December 5, 2026. This spec is released at 10:45 AM. Commits pushed after 7:00 PM are ignored.

**Rules**

- Solo only.
- Any language, framework, database and coding agent is allowed.
- Harnesses built in advance are allowed: agent configs, CLAUDE.md files, skills, prompts, and general-purpose tools and test helpers that aren't written for this spec.
- Everything specific to Gatehouse must be written during the event. That includes app code, project skeletons, Dockerfiles, migrations and tests. The repo's first commit must be after 10:45 AM. We compare commit dates with GitHub's push times.
- The spec will change during the event. Addenda will be released partway through, and they are part of the scored spec.
- Where this spec is silent, make a reasonable decision and write it down in `DECISIONS.md`. The hidden tests only check behaviour this spec and its addenda define.

**Submission**

1. A **public** GitHub repo. Email its link to **pierresarrailh@gmail.com** before 7:00 PM, with your name in the subject line. Make sure the repo is public before you send it: we can't score a repo we can't open.
2. `docker compose up` from the repo root starts everything. No other setup steps. If it doesn't start, it can't be scored.
3. `README.md` covers the architecture, how to run your tests, and known limitations.
4. `HARNESS.md` describes your agent setup and where your harness files live in the repo. Include those files.
5. `DECISIONS.md` lists the judgment calls you made where the spec was silent.

## Runtime contract

The hidden test suite talks to your app only through this contract. Breaking it means failing tests, even if the feature works.

- The API listens on `http://localhost:8080`, and every route below is under `/api`.
- `GET /api/health` returns `200 {"status":"ok"}` once the app is ready. It must be ready within 60 seconds of `docker compose up`.
- Data persists across `docker compose restart`. Tests reset state by running `docker compose down -v` followed by `up`.
- Requests and responses are JSON (`application/json`) unless a route says otherwise.
- All money is in integer cents. All timestamps in responses are UTC ISO 8601 with a `Z` suffix.
- IDs are opaque strings. Clients must not be able to guess other resources' IDs.
- Authenticated requests send `Authorization: Bearer <token>`.

**Environment variables your app must read** (set these defaults in `docker-compose.yml`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `ORDER_HOLD_SECONDS` | `600` | How long a pending order holds inventory |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2` | Base delay for webhook retry backoff |
| `WEBHOOK_ALLOWED_HOSTS` | (empty) | Comma-separated hostnames exempt from the private-address block (see Webhooks) |

**Error format.** Every non-2xx response has this body:

```json
{"error": {"code": "sold_out", "message": "Human-readable detail"}}
```

| Status | When |
| --- | --- |
| 400 | Invalid input |
| 401 | Missing, invalid or expired token |
| 402 | Payment failed |
| 403 | Authenticated and allowed to see the resource, but not allowed to perform this action |
| 404 | Resource doesn't exist, **or** the caller isn't allowed to see it |
| 409 | State conflict |
| 413 | Request or upload too large |
| 429 | Rate limited |

Never reveal that another tenant's resource exists. Cross-tenant access is always a 404, never a 403.

When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409.

**Error codes.** Use exactly these codes. Each rule below names the code it uses.

| Status | Codes |
| --- | --- |
| 400 | `validation_error`, `invalid_local_time`, `invalid_card`, `max_per_order_exceeded`, `unsupported_media_type` |
| 401 | `unauthenticated` |
| 402 | `payment_declined` |
| 403 | `forbidden` |
| 404 | `not_found` |
| 409 | `email_taken`, `slug_taken`, `already_member`, `last_owner`, `no_ticket_types`, `event_cancelled`, `quantity_below_sold`, `sold_out`, `sales_closed`, `idempotency_conflict`, `invalid_order_state`, `already_refunded`, `ticket_checked_in`, `not_sold_out`, `already_on_waitlist`, `already_checked_in`, `ticket_void` |
| 413 | `payload_too_large` |
| 429 | `rate_limited` |

Any 400 without a more specific code above is `validation_error`.

**Pagination.** Every list endpoint accepts `?limit=` (default 50, max 100) and `?cursor=`, and returns `{"items": [...], "next_cursor": "..." | null}`. Items come back oldest first. A `limit` over 100 is treated as 100. A `limit` under 1, or a cursor the server didn't issue, returns 400.

## Domain model and roles

Any user can create an organization. Within an org, a user has exactly one role: **owner** or **staff**. Anyone who is not a member is a plain **attendee** from that org's point of view.

| Entity | Key fields |
| --- | --- |
| User | id, email (unique, case-insensitive), name, password hash |
| Organization | id, name, slug (unique) |
| Membership | org, user, role (`owner` or `staff`) |
| Event | id, org, title, description, timezone, starts\_at, ends\_at, status (`draft`, `published`, `cancelled`), cover image |
| Ticket type | id, event, name, price\_cents, quantity, max\_per\_order, sales\_start, sales\_end |
| Order | id, user, event, items, total\_cents, status, expires\_at, idempotency key |
| Ticket | id, order, ticket type, holder email, code, status (`valid`, `void`, `checked_in`) |
| Waitlist entry | ticket type, user, created\_at |
| Ledger entry | org, order, type (`payment` or `refund`), amount\_cents, created\_at |
| Webhook | org, url, event types, secret |

**Permissions**

| Action | Owner | Staff | Attendee |
| --- | --- | --- | --- |
| View org, its events (including drafts) and orders | Yes | Yes | No (404) |
| Create, edit and publish events and ticket types | Yes | Yes | No |
| Cancel events | Yes | No | No |
| Check in tickets, view attendees, import and export CSV, upload covers | Yes | Yes | No |
| Issue refunds, view the ledger | Yes | No | No |
| Manage members and webhooks | Yes | No | No |
| View published events, buy tickets, join waitlists | Yes | Yes | Yes |
| View an order | Their own, plus all orders for org events | Same as owner | Their own only |
| Pay or cancel an order | Their own only | Their own only | Their own only |

A member forbidden from an action in their own org gets 403 `forbidden`. A non-member gets 404 for anything inside an org.

Owners and staff can see orders for their org's events, so paying or cancelling one that isn't theirs is a 403. For anyone else it is a 404.

There is no way to delete an event. Cancel it instead.

## API: auth, orgs and members

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/auth/register` | Anyone | `email`, `password`, `name` | `201 {user, token}` |
| `POST /api/auth/login` | Anyone | `email`, `password` | `200 {user, token}` |
| `POST /api/auth/logout` | Authenticated | (none) | `204` |
| `GET /api/me` | Authenticated | (none) | `200 {user}` |
| `POST /api/orgs` | Authenticated | `name`, `slug` | `201 {org}`, and the creator becomes owner |
| `GET /api/orgs` | Authenticated | (none) | `200` paginated list of orgs the caller belongs to, each with the caller's `role` |
| `GET /api/orgs/{orgId}` | Member | (none) | `200 {org}` |
| `GET /api/orgs/{orgId}/members` | Member | (none) | `200` paginated list of `{user, role}` |
| `POST /api/orgs/{orgId}/members` | Owner | `email`, `role` | `201 {user, role}` |
| `PATCH /api/orgs/{orgId}/members/{userId}` | Owner | `role` | `200 {user, role}` |
| `DELETE /api/orgs/{orgId}/members/{userId}` | Owner | (none) | `204` |

**Rules**

- Passwords are 10 to 1,024 characters. Store them only as a slow salted hash (bcrypt, scrypt or argon2).
- Duplicate email on register returns 409 `email_taken`. Email comparison is case-insensitive. Registration is allowed to reveal that an email is taken; login is not.
- Login failure returns 401 `unauthenticated` with the same message whether the email exists or not.
- Tokens expire after 24 hours. After logout, that token is rejected with 401.
- More than 10 failed logins for one email within 60 seconds returns 429 `rate_limited` for that email until the window passes, even with the right password.
- Slugs are lowercase letters, digits and hyphens, 3 to 40 characters, unique. A duplicate returns 409 `slug_taken`.
- Adding a member requires an existing user with that email, otherwise 404. Adding someone who is already a member returns 409 `already_member`, whatever the role. `PATCH` or `DELETE` for a user who isn't a member returns 404.
- An org must always have at least one owner. Removing or demoting the last owner returns 409 `last_owner`, also when two owners demote each other at the same moment.
- `user` objects never include password hashes or tokens.

## API: events and ticket types

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/orgs/{orgId}/events` | Owner, staff | `title`, `description`, `timezone`, `starts_at_local`, `ends_at_local` | `201 {event}` with status `draft` |
| `GET /api/orgs/{orgId}/events` | Member | (none) | `200` paginated list, all statuses |
| `GET /api/orgs/{orgId}/events/{eventId}` | Member | (none) | `200 {event, ticket_types}`, any status |
| `PATCH /api/orgs/{orgId}/events/{eventId}` | Owner, staff | Any of the create fields | `200 {event}` |
| `POST /api/orgs/{orgId}/events/{eventId}/publish` | Owner, staff | (none) | `200 {event}` |
| `POST /api/orgs/{orgId}/events/{eventId}/cancel` | Owner | (none) | `200 {event}` |
| `POST /api/orgs/{orgId}/events/{eventId}/ticket-types` | Owner, staff | `name`, `price_cents`, `quantity`, `max_per_order`, `sales_start`, `sales_end` | `201 {ticket_type}` |
| `PATCH /api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}` | Owner, staff | Any of the create fields | `200 {ticket_type}` |
| `GET /api/events` | Anyone, no auth | (none) | `200` paginated list of published events. `?org={slug}` limits it to one org; an unknown slug gives an empty list |
| `GET /api/events/{eventId}` | Anyone, no auth | (none) | `200 {event, ticket_types}` for published events only |

**Time zones**

- `timezone` is an IANA name such as `America/Toronto`. Unknown zones return 400 `validation_error`.
- `starts_at_local` and `ends_at_local` are wall-clock times with no offset, like `2027-03-14T10:00`.
- Responses include both the local times and `starts_at` and `ends_at` in UTC.
- A local time that doesn't exist because of a DST jump forward (for example `2027-03-14T02:30` in Toronto) returns 400 `invalid_local_time`.
- A local time that occurs twice because of a DST fall back resolves to the **earlier** occurrence.
- `ends_at` must be after `starts_at`, otherwise 400.

**Rules**

- `PATCH` changes only the fields sent.
- An event can only be published if it has at least one ticket type, otherwise 409 `no_ticket_types`. Publishing an event that is already published returns 200 and changes nothing.
- Editing, publishing or cancelling a cancelled event, or adding or editing its ticket types, returns 409 `event_cancelled`.
- Draft and cancelled events return 404 on the public routes.
- `price_cents` is an integer from 0 to 100,000,000. `quantity` is 1 to 1,000,000. `max_per_order` is 1 to 1,000 and defaults to 10.
- `sales_start` and `sales_end` are UTC timestamps. Either can be omitted. Without `sales_end`, sales stay open until the event starts. Sales always close when the event starts.
- Ticket type responses include `remaining`: quantity minus tickets that are sold or held by pending orders.
- Lowering `quantity` below the number sold plus held returns 409 `quantity_below_sold`.
- **Cancelling an event** voids every ticket that isn't already void (checked-in tickets included), refunds every one of them that was paid for (with ledger entries and `order.refunded` webhooks), cancels pending orders and clears the waitlist. It then fires `event.cancelled`. Drafts and events that have already started can be cancelled. Cancelling is permanent.

## API: orders and payments

The tests hammer this part with concurrent requests. Overselling a ticket type even once is the most expensive bug in the scoring.

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/events/{eventId}/orders` | Authenticated | `items: [{ticket_type_id, quantity}]`, plus an `Idempotency-Key` header | `201 {order, tickets}` |
| `POST /api/orders/{orderId}/pay` | Order's buyer | `card_number` | `200 {order, tickets}` |
| `POST /api/orders/{orderId}/cancel` | Order's buyer | (none) | `200 {order}` |
| `GET /api/orders/{orderId}` | Buyer, or owner or staff of the event's org | (none) | `200 {order, tickets}` |
| `GET /api/me/orders` | Authenticated | (none) | `200` paginated list of the caller's orders |
| `GET /api/me/tickets` | Authenticated | (none) | `200` paginated list of tickets whose `holder_email` is the caller's email |
| `GET /api/orgs/{orgId}/orders` | Owner, staff | (none) | `200` paginated list of orders for the org's events |

**Order statuses:** `pending`, `paid`, `cancelled`, `expired`, `partially_refunded`, `refunded`.

**Creating an order**

- Orders are only allowed for published events. A draft, cancelled or unknown event returns 404.
- Orders are all-or-nothing. If any line can't be filled, nothing is held, and the response is 409 `sold_out`.
- A ticket type that doesn't belong to this event returns 400 `validation_error`.
- Lines for the same ticket type are added together. If the total for a ticket type exceeds its `max_per_order`, the response is 400 `max_per_order_exceeded`.
- Ordering outside the sales window, or after the event has started, returns 409 `sales_closed`.
- A successful order holds its inventory for `ORDER_HOLD_SECONDS` and returns `expires_at`.
- If the order total is 0, it is created directly as `paid`, tickets are issued immediately, and no ledger entry is written.

**Idempotency**

- `Idempotency-Key` is required, 1 to 255 printable ASCII characters, otherwise 400. Keys are scoped per user and remembered for at least 24 hours.
- The same key with the same body returns the original response with the same status code, and creates nothing new. Line order and how lines are split don't make a body different.
- The same key with a different body returns 409 `idempotency_conflict`.
- A request that failed doesn't use up its key.
- Concurrent requests with the same key must still produce exactly one order.

**Mock payments**

- Card `4242424242424242` succeeds. Card `4000000000000002` returns 402 `payment_declined`, and the order stays `pending`. Any other value returns 400 `invalid_card`.
- Paying an order that is not `pending` returns 409 `invalid_order_state`. Paying twice must never charge twice or issue tickets twice.
- Never store or log the full card number. Orders may store `card_last4`.
- A successful payment writes one `payment` ledger entry for the order total and issues one ticket per unit bought.

**Expiry and cancellation**

- Unpaid orders past `expires_at` become `expired`, and their inventory is released. Paying or cancelling after `expires_at` returns 409 `invalid_order_state`, even if the order still shows `pending` a moment later.
- Cancelling a pending order releases its inventory immediately. Cancelling an order that isn't `pending` returns 409 `invalid_order_state`.
- Released inventory goes to the waitlist first (see Waitlist).

**Tickets**

- Each ticket has a `code` with at least 128 bits of randomness. Codes must not be guessable or sequential.
- A ticket's `holder_email` defaults to the buyer's email.

## API: refunds, ledger and waitlist

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/orgs/{orgId}/orders/{orderId}/refunds` | Owner | `ticket_ids: [...]`, plus an `Idempotency-Key` header | `201 {refund, order}` |
| `GET /api/orgs/{orgId}/ledger` | Owner | (none) | `200 {items, next_cursor, summary}` |
| `POST /api/events/{eventId}/ticket-types/{ttId}/waitlist` | Authenticated | (none) | `201 {position}` |
| `DELETE /api/events/{eventId}/ticket-types/{ttId}/waitlist` | Authenticated | (none) | `204` |
| `GET /api/events/{eventId}/ticket-types/{ttId}/waitlist/me` | Authenticated | (none) | `200 {position}`, or 404 if not on the list |

**Refunds**

- Only orders that are `paid` or `partially_refunded` can be refunded. Others return 409 `invalid_order_state`.
- A refund covers specific tickets. The amount is the sum of those tickets' prices.
- Refunded tickets become `void`, and their inventory is released.
- The order becomes `refunded` when all its tickets are void, otherwise `partially_refunded`.
- A ticket from another order returns 400. A ticket that is already void returns 409 `already_refunded`. A checked-in ticket returns 409 `ticket_checked_in`. If any ticket fails, nothing is refunded.
- Refunds are idempotent in the same way as orders: the same key never refunds twice.
- Each refund writes one `refund` ledger entry and fires `order.refunded`.

**Ledger**

- The ledger is a paginated list of entries, plus a `summary` that always covers the whole org, whatever page is returned.
- Ledger entries are append-only. Nothing ever updates or deletes one.
- `summary` is `{gross_cents, refunded_cents, net_cents}`. `gross_cents` is the sum of all `payment` entries, `refunded_cents` is the sum of all `refund` entries, and `net_cents = gross_cents - refunded_cents`.
- At any moment, `gross_cents` equals the total of every order that was ever paid, whatever its status now, and `refunded_cents` equals the total price of every ticket voided by a refund or an event cancellation. The tests check this after concurrent buying and refunding.

**Waitlist**

- Joining needs a published event that hasn't started (otherwise 404 or 409 `sales_closed`) and a ticket type whose `remaining` is 0 (otherwise 409 `not_sold_out`). Joining twice returns 409 `already_on_waitlist`.
- Positions start at 1 and are first come, first served. When someone leaves or is promoted, everyone behind them moves up. Leaving without being on the list returns 404.
- When inventory is released (cancel, expiry, refund), the first person in line automatically gets a `pending` order for 1 ticket, holding it for `ORDER_HOLD_SECONDS`. They are removed from the waitlist, and a `waitlist.promoted` webhook fires. If the ticket type's price is 0, the order is `paid` instead, as for any free order.
- Each released unit promotes one person. If a promoted order expires or is cancelled, the next person in line is promoted.
- Released inventory goes back on public sale only when the waitlist is empty.

## API: check-in, attendees, CSV and cover images

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/orgs/{orgId}/events/{eventId}/check-in` | Owner, staff | `code` | `200 {ticket}` |
| `GET /api/orgs/{orgId}/events/{eventId}/attendees` | Owner, staff | (none) | `200` paginated list of tickets with holder and status; supports `?q=` to search by name or email |
| `POST /api/orgs/{orgId}/events/{eventId}/attendees/import` | Owner, staff | `multipart/form-data` with a `file` field | `200 {imported, errors}` |
| `GET /api/orgs/{orgId}/events/{eventId}/attendees.csv` | Owner, staff | (none) | `200 text/csv` |
| `PUT /api/orgs/{orgId}/events/{eventId}/cover` | Owner, staff | `multipart/form-data` with a `file` field | `200 {cover_url}` |
| `GET /api/events/{eventId}/cover` | Anyone, for published events | (none) | `200` image bytes |

**Check-in**

- A valid ticket for this event becomes `checked_in` with a `checked_in_at` timestamp.
- A second check-in returns 409 `already_checked_in`. If two scanners submit the same code at the same moment, exactly one gets 200.
- A void ticket returns 409 `ticket_void`. An unknown code, or a ticket for a different event, returns 404.

**Attendees**

- `?q=` matches a case-insensitive substring of the holder's name or email. `%` and `_` are matched literally.

**CSV import**

- Columns are `email`, `name`, `ticket_type`, with a header row. `ticket_type` is a ticket type name for this event. The file is UTF-8.
- Each valid row issues one complimentary ticket (price 0, no order, no ledger entry) with that holder.
- Invalid rows are skipped and reported as `errors: [{row, reason}]`, where `row` counts data rows from 1. Valid rows are still imported.
- If the valid rows need more tickets than `remaining` for any ticket type, the whole import is rejected with 409 `sold_out` and nothing is created.
- A file over 1 MB (1,048,576 bytes) or with more than 1,000 data rows returns 413 `payload_too_large`.

**CSV export**

- Columns are `ticket_id`, `email`, `name`, `ticket_type`, `status`, `checked_in_at`, with every ticket of the event in every status.
- The file must be safe to open in Excel or Google Sheets, whatever attendees typed as their name.

**Cover images**

- PNG and JPEG only, detected from the file contents, not the filename or `Content-Type`. Anything else returns 400 `unsupported_media_type`.
- A file over 5 MB (5,242,880 bytes) returns 413 `payload_too_large`.
- Served with the correct `Content-Type`. A new upload replaces the old one.
- Event objects include `cover_url`, which is null when there is no cover.

## Webhooks

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/orgs/{orgId}/webhooks` | Owner | `url`, `events: [...]` | `201 {webhook, secret}`. The secret is shown only here. |
| `GET /api/orgs/{orgId}/webhooks` | Owner | (none) | `200` paginated list, without secrets |
| `DELETE /api/orgs/{orgId}/webhooks/{webhookId}` | Owner | (none) | `204` |
| `GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries` | Owner | (none) | `200` paginated list of attempts, each with `status_code` (null if there was no response) and `created_at` |

**Event types:** `order.paid`, `order.refunded`, `ticket.checked_in`, `waitlist.promoted`, `event.cancelled`.

**Delivery**

- Delivered as `POST` with a JSON body: `{"id", "type", "created_at", "data"}`. `id` is unique per event and is the same on every retry.
- `data` holds the objects the API returns for that resource, such as `{"order": {...}}`. Ticket codes are never sent in webhooks.
- Headers: `X-Gatehouse-Timestamp` (Unix seconds) and `X-Gatehouse-Signature: sha256=<hex>`, where the hex is HMAC-SHA256 of `timestamp + "." + raw_body`, keyed with the webhook secret.
- Delivery is asynchronous. It must never slow down or fail the API request that triggered it.
- Any non-2xx response, a redirect, or no response within 5 seconds is a failure. Redirects are never followed. Retry up to 5 attempts in total, waiting `WEBHOOK_RETRY_BASE_SECONDS × 2^(attempt − 1)` after each failed attempt.
- Every triggering action produces exactly one logical delivery per subscribed webhook, even under concurrency and across a restart of the app.

**URL rules**

- Only `http` and `https` URLs are accepted.
- URLs whose host resolves to any loopback, private, link-local or cloud metadata address are rejected with 400, both when registering and at delivery time.
- The one exception is hostnames listed in `WEBHOOK_ALLOWED_HOSTS`, matched exactly and ignoring case. The test suite sets this to point at its own receiver.

## Non-functional requirements and scoring

**Requirements**

- Under 50 concurrent clients, p95 latency stays under 500 ms on reads and order creation. It is measured on an org with 100 events, 10,000 tickets and 5,000 ledger entries, against these routes: the public event list and detail, order detail, the org's order list, the attendee list, the ledger, and order creation. List routes are called with their default `limit`.
- No secrets (passwords, tokens, webhook secrets, card numbers) appear in logs or API responses where they don't belong.
- No hardcoded credentials in the repo. Config comes from environment variables in `docker-compose.yml`.
- The app must survive malformed input (bad JSON, wrong types, huge strings, unexpected fields) with a 4xx, never a 500 or a crash.

**Scoring** (out of 100)

| Category | Points | How it's measured |
| --- | --- | --- |
| Hidden test suite | 40 | Percentage of functional tests passed, including the addenda |
| Security | 25 | Starts at 25. Each distinct vulnerability found by automated attacks and agent-driven review deducts points by severity: critical 8, high 4, medium 2, low 1. The score can't go below 0. |
| Correctness under load | 15 | Concurrency tests: overselling, double payment, double check-in, ledger balance |
| Architecture and documentation | 10 | Judges review structure, readability, your own tests, README, HARNESS.md and DECISIONS.md |
| Speed | 10 | Earlier final commits score higher. Only awarded if you pass at least 80% of the hidden tests. |

Ties are broken by security score. Results are announced within a week of the event.


---

<!-- Addendum A received Dec 5 2026, 12:59 PM ET (spec version 2). Verbatim below; earlier text unchanged. -->

# Addendum A: Teams

Dec 5, 2026 · @Pierre

Organizations can now be split into nested teams, and permissions inherit down the tree. This addendum is part of the scored spec, and everything in the original spec still applies unless this addendum changes it.

## New endpoints

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/orgs/{orgId}/teams` | See "Managing teams" | `name`, `parent_team_id` (optional) | `201 {team}` |
| `GET /api/orgs/{orgId}/teams` | Any org member | (none) | `200` paginated list of teams, each with `id`, `name` and `parent_team_id` |
| `PATCH /api/orgs/{orgId}/teams/{teamId}` | Org owner | `name`, `parent_team_id` (either, or both) | `200 {team}` |
| `DELETE /api/orgs/{orgId}/teams/{teamId}` | Org owner | (none) | `204` |
| `GET /api/orgs/{orgId}/teams/{teamId}/members` | Any org member | (none) | `200` paginated list of `{user, role}` |
| `POST /api/orgs/{orgId}/teams/{teamId}/members` | See "Managing teams" | `user_id`, `role` (`lead` or `member`) | `201 {team_id, user, role}` |
| `DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}` | See "Managing teams" | (none) | `204` |

Events gain an optional `team_id`, settable on create and update, and returned on every event object. A null `team_id` means the event belongs to no team.

## Words used below

- A team's **subtree** is the team itself plus all of its descendants.
- A user **covers** an event if the event has no team, or if its team is in the subtree of any team the user belongs to.
- A user **leads** an event if its team is in the subtree of a team where they are `lead`. Nobody leads an event that has no team.

## Permission rules

1. A user must already be an org member to join a team. Otherwise 404.
2. Org owners keep full access to everything, as before. Owners can also belong to teams, which changes nothing for them.
3. Org staff who belong to **no** team keep their current access to every event in the org.
4. Org staff who belong to **at least one** team can only see and manage events they cover.
5. A team `lead` can additionally issue refunds, view the ledger and manage webhooks, but only for events they lead (see "Leads" below).
6. A team `member` has the same event access as org staff, limited by rule 4.
7. Access never flows up or sideways. A member of `Toronto > Music` cannot see events owned by `Toronto` or `Toronto > Sports`.
8. Events a staff member can't see are 404 for them, not 403, on every route that takes an event or something inside it (orders, tickets, check-in, attendees, CSV, covers). Event lists, attendee lists, order lists, the ledger and CSV exports are all filtered by the same rule.
9. Public routes, and buyers' access to their own orders and tickets, are not affected by teams.

## Managing teams

- Only org owners can create root teams (no `parent_team_id`). The lead of a team, or of any of its ancestors, can create child teams under it.
- Org owners can add and remove team members anywhere. A lead can add and remove members and leads in any team in their subtree, with one limit: a lead can only add users who are already in a team of that subtree. Only an org owner can add a user to their first team, or remove a user from their last team. A lead who tries either gets 403. This applies to leads removing themselves too.
- A user can belong to several teams, with one role in each. Adding someone already in that team returns 409 `already_member`, whatever the role. Removing someone who isn't in it returns 404.
- Removing a user from the org removes them from all its teams. Deleting a team removes its memberships.
- When a staff member leaves their last team, rule 3 applies again and they can see every event in the org. This is intended, which is why only an org owner can make it happen. Removing a user from the org doesn't count, since they lose all access anyway.
- Staff without the right to manage a team get 403. Teams of other orgs are 404.

## Events and teams

- `team_id` must be a team of the same org, otherwise 404.
- On create, staff in teams can set `team_id` to no team or to any team whose events they would cover. Staff in no team can set any team of the org.
- Changing an existing event's `team_id` needs one of these:
  - the org owner role, or
  - leading the event's current team **and** the new team. Leads can't move an event to no team.
  Anyone else gets 403 if they can see the event.

## Leads

- A lead can refund orders for events they lead, using the existing refunds route.
- A lead can view the ledger. It only contains entries for events they lead, and `summary` covers the same entries.
- A lead can create, list and delete webhooks, using the existing webhook routes. A lead's webhook belongs to that lead: it only receives events for events the lead leads when the event fires, and the lead only sees and deletes their own webhooks. Webhooks created by an org owner receive everything, as before.
- A lead whose team membership is removed keeps their webhooks, which receive nothing until they lead events again.

## Constraints

- A root team is level 1. Teams nest up to 5 levels deep. Creating or moving a team so that any team would be deeper returns 400 `team_too_deep`.
- Setting a parent that is the team itself or one of its descendants returns 400 `team_cycle`.
- Deleting a team with child teams or events returns 409 `team_not_empty`.

## New error codes

| Status | Codes |
| --- | --- |
| 400 | `team_too_deep`, `team_cycle` |
| 409 | `team_not_empty`, `already_member` |


---

<!-- Addendum B received Dec 5 2026, 1:58 PM ET (spec version 3). Verbatim below; earlier text unchanged. -->

# Addendum B: Promo codes, transfers, reserved seats and fees

Dec 5, 2026 · @Pierre

Four changes: organizers can sell with promo codes, charge fees and tax, and sell reserved seats, and ticket holders can pass their tickets on to someone else. This addendum is part of the scored spec. The original spec and Addendum A still apply unless this addendum changes them.

Team rules from Addendum A apply to every new organizer route below: staff in teams can only use them for events they cover.

## 1. Promo codes

### Endpoints

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/orgs/{orgId}/events/{eventId}/promo-codes` | Owner, staff | See below | `201 {promo_code}` |
| `GET /api/orgs/{orgId}/events/{eventId}/promo-codes` | Owner, staff | (none) | `200` paginated list of promo codes |
| `PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}` | Owner, staff | `max_redemptions`, `ends_at`, `active` (any of them) | `200 {promo_code}` |

### Fields

| Field | Rules |
| --- | --- |
| `code` | Required. 4 to 32 characters: letters, digits and hyphens. Matched without regard to case, and returned in upper case. Unique within the event, otherwise 409 `promo_code_taken`. |
| `discount_type` | Required. `percent` or `amount`. |
| `discount_value` | Required integer. 1 to 100 for `percent`, at least 1 (cents) for `amount`. |
| `max_redemptions` | Optional integer of at least 1. Null means unlimited. |
| `ticket_type_ids` | Optional list of this event's ticket types. The code only discounts those. Omitted or empty means every ticket type of the event. Another event's ticket type returns 400. |
| `starts_at`, `ends_at` | Optional UTC timestamps. The code only works between them. `ends_at` must be after `starts_at`. |
| `active` | Defaults to `true`. An inactive code doesn't work. |

Responses also include `id`, `redemptions` (the current count, see below) and `created_at`.

### Editing

- Only `max_redemptions`, `ends_at` and `active` can change. Any other field returns 400.
- Lowering `max_redemptions` below the current `redemptions` returns 409 `max_redemptions_below_used`.
- Promo codes can't be deleted. Set `active` to `false` instead.

### Using a code

- `POST /api/events/{eventId}/orders` accepts an optional `promo_code` in the body. One code per order.
- A code that doesn't exist for this event, is inactive, is outside its time window, or doesn't apply to any ticket type in the order returns 400 `invalid_promo_code`. All four cases use the same message.
- A code that has reached `max_redemptions` returns 409 `promo_code_exhausted`.
- Each user can redeem a given code only once. A second order by the same user with the same code returns 409 `promo_code_already_used`, as long as their first order is `pending` or was paid.
- Each order with a code counts as one redemption, however many tickets it has. The redemption counts from the moment the order is created.
- If the order expires or is cancelled before it is paid, the redemption is released: the count goes down by one, and the user can use the code again. Refunds never release a redemption.
- `max_redemptions` must never be exceeded, and a user must never redeem a code twice, even when many orders with the same code arrive at once.
- The promo code is part of the body for idempotency. The same key with a different code, or with a code where there was none, returns 409 `idempotency_conflict`. A replay doesn't count as another redemption.
- Waitlist promotions never use promo codes.

## 2. Fees and tax

### New fields

| On | Field | Rules |
| --- | --- | --- |
| Ticket type | `fee_cents` | Service fee per ticket. Integer from 0 to 100,000,000. Defaults to 0. Settable on create and `PATCH`. |
| Event | `tax_rate_bps` | Tax rate in basis points (1 bp = 0.01%, so 1,300 is 13%). Integer from 0 to 2,500. Defaults to 0. Settable on create and `PATCH`. |

### What a ticket costs

Each ticket is priced when its order is created, and stores these values, which never change afterwards:

| Field | Value |
| --- | --- |
| `price_paid_cents` | The ticket type's `price_cents`, minus any promo discount |
| `fee_cents` | The ticket type's `fee_cents`. Promo codes never discount fees. |
| `tax_cents` | `(price_paid_cents + fee_cents) × tax_rate_bps / 10,000`, rounded to the nearest cent, with halves rounded up |

- A promo discount per ticket is `floor(price_cents × discount_value / 100)` for `percent`, and `min(discount_value, price_cents)` for `amount`. It only applies to tickets of eligible ticket types.
- Orders return `subtotal_cents` (ticket prices before discount), `discount_cents`, `fees_cents`, `tax_cents` and `total_cents`, where `total_cents = subtotal_cents - discount_cents + fees_cents + tax_cents`. Each is the sum over the order's tickets.
- An order is free only when its `total_cents` is 0. A ticket with price 0 but a fee is not free.
- Changing a ticket type's price or fee, or an event's tax rate, never changes orders that already exist.
- Public ticket type responses include `fee_cents`, and public event responses include `tax_rate_bps`, so buyers can see the full price before ordering.
- Tickets issued by CSV import cost nothing: price, fee and tax are all 0.

### Refunds

- A refund returns each ticket's `price_paid_cents + tax_cents`. **Fees are not refunded.**
- **Cancelling an event** refunds everything paid, fees included: `price_paid_cents + fee_cents + tax_cents` for each ticket.
- Each void ticket records `refunded_cents`, the amount paid back for it.
- A refund's `amount_cents` is the sum of its tickets' `refunded_cents`.

### Ledger

- A `payment` entry is the order's `total_cents`.
- `summary` gains `fees_cents` and `tax_cents`: the fees and tax that have been charged and not refunded.
- The ledger rules now read: `gross_cents` equals the total of every order that was ever paid, and `refunded_cents` equals the sum of `refunded_cents` over every void ticket. `net_cents = gross_cents - refunded_cents` as before.

## 3. Reserved seats

### Seated ticket types

- A ticket type can be **seated**. Create it with `seats`: a list of 1 to 5,000 seat labels, instead of `quantity`. Its `quantity` is the number of seats.
- Labels are 1 to 10 characters: letters, digits and hyphens, such as `A12` or `BAL-3`. They are unique within the ticket type, and orders match them, ignoring case. Responses use the label as it was created.
- Sending both `seats` and `quantity`, or neither, returns 400.
- Seats can't be changed after the ticket type is created. `PATCH` with `seats` or `quantity` on a seated ticket type returns 400.
- Ticket type responses include `seated: true` or `false`. For seated types, `remaining` is the number of available seats.

### Seat map

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `GET /api/events/{eventId}/ticket-types/{ttId}/seats` | Anyone, for published events | (none) | `200` paginated list of `{label, status}` in the order they were created |

`status` is `available`, `held` (in a pending order) or `sold`. Seats freed by a refund, expiry or cancellation are `available` again, unless the waitlist takes them first.

### Buying seats

- An order line for a seated ticket type sends `seats: ["A1", "A2"]` instead of `quantity`. Its quantity is the number of seats.
- Sending `quantity` for a seated type, `seats` for an unseated one, an unknown label, or the same seat twice in one order returns 400 `validation_error`.
- If any requested seat isn't available, nothing is held and the response is 409 `seat_unavailable`.
- `max_per_order` counts seats.
- For idempotency, the order of seats in a line doesn't make a body different.
- Each ticket of a seated type has a `seat` label. Tickets of unseated types have `seat: null`.
- A seat is never held or sold twice. When orders asking for overlapping seats arrive at the same moment, each seat goes to at most one of them, and every request gets a normal response, never a 500 or a timeout.

### Seats and other features

- **Waitlist:** works as before. A freed seat goes to the first person in line, as a `pending` order for that seat.
- **CSV import:** rows for a seated ticket type are invalid and reported in `errors`.
- **Transfers:** a transferred ticket keeps its seat.
- **Check-in, attendee lists and CSV exports** show each ticket's `seat`. The export gains a `seat` column after `ticket_type`.

## 4. Ticket transfers

### Endpoints

| Method and path | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/tickets/{ticketId}/transfer` | The ticket's current holder | `to_email` | `200 {ticket}` |
| `GET /api/tickets/{ticketId}` | The ticket's current holder | (none) | `200 {ticket}` |

The current holder is the authenticated user whose email matches the ticket's `holder_email`, ignoring case. Anyone else gets 404 on both routes, including the buyer once the ticket has been passed on.

### Rules

- Only a `valid` ticket can be transferred. A void ticket returns 409 `ticket_void`. A checked-in ticket returns 409 `ticket_checked_in`.
- Transfers are allowed only while the event is published and hasn't started. Otherwise 409 `transfer_closed`.
- `to_email` must be a valid email, and different from the current holder's email, otherwise 400. The recipient doesn't need an account.
- A ticket can be transferred at most 3 times. The fourth attempt returns 409 `transfer_limit_reached`.
- A transfer sets `holder_email` to `to_email`, issues a **new** `code`, and adds 1 to the ticket's `transfer_count`. The ticket keeps its `id`, its order, its seat and everything it cost.
- The old code stops working at once. Checking in with it returns 404, like any unknown code.
- The new holder sees the ticket in `GET /api/me/tickets`. The previous holder no longer does.
- A transfer fires a `ticket.transferred` webhook. Its `data` holds the ticket without its code, plus `from_email` and `to_email`.

### Who sees the code

- Ticket codes let people in, so after a transfer only the new holder and the org's owners and staff may see the new code.
- `GET /api/orders/{orderId}` and `GET /api/me/orders` still show the buyer every ticket of their order, but without `code` for tickets someone else now holds. Their `holder_email` is shown.
- Attendee lists and CSV exports show the current holder.

### Races

The tests run transfers at the same moment as check-ins, refunds and other transfers of the same ticket. In every case, exactly one action wins, and the others fail as if it had already happened:

- Transfer and check-in with the old code: either the ticket is checked in and the transfer gets 409 `ticket_checked_in`, or the ticket is transferred and the check-in gets 404.
- Transfer and refund: either the ticket is void and the transfer gets 409 `ticket_void`, or the ticket is transferred and then refunded.
- Two transfers of the same ticket: exactly one succeeds. The other gets 404, because its caller is no longer the holder.

### Refunds of transferred tickets

- Refunds still go to the order's buyer, and work as before. A transferred ticket that is refunded becomes `void` for its new holder.

## New webhook event type

`ticket.transferred`

## New error codes

| Status | Codes |
| --- | --- |
| 400 | `invalid_promo_code` |
| 409 | `promo_code_taken`, `promo_code_exhausted`, `promo_code_already_used`, `max_redemptions_below_used`, `seat_unavailable`, `transfer_closed`, `transfer_limit_reached` |
