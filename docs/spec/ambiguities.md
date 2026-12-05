# Spec ambiguities (v1)

Each entry: the spec text, the readings, the reading we build to (what a literal test author would pick) and why. Clause ids are filled in once the ledger lands. "Ask" marks the ones worth asking the organisers, most score-relevant first. An organiser answer becomes a clause with `"source": "organiser, <time>"`.

## Ask in the room

Organiser answers (Pierre, relayed by Joey, 11:24 AM ET): A1 confirmed (11th attempt is rate limited; the answer read "428", taken as a typo for the spec's 429 `rate_limited`); A4 confirmed (one refund ledger entry and one `order.refunded` per order); A5 confirmed (a 0 refund entry is written). A2, A3, A6 and A7: "decide and record in DECISIONS.md"; tests fetch whatever `cover_url` returns. Our readings below stand.

**A1. Login rate limit boundary.** "More than 10 failed logins for one email within 60 seconds returns 429 `rate_limited`".
Readings: (a) attempts 1 to 10 fail with 401, the 11th attempt already returns 429; (b) the 11th failure is still 401 and the 12th returns 429.
Chosen: (a). A test author sends 10 bad passwords, then expects 429 on the next try, including with the right password. Failures are counted per email, case-insensitive, whether or not the user exists, in a sliding 60 s window; a 429 attempt is not itself counted.

**A2. Public routes with a bad token.** `GET /api/events`, `GET /api/events/{eventId}` and the cover are "Anyone, no auth". If a request sends an invalid or expired `Authorization` header there:
Readings: (a) ignore it and serve as anonymous; (b) 401.
Chosen: (a). "No auth" routes never look at the header.

**A3. `cover_url` shape.** Readings: (a) a path, `/api/events/{eventId}/cover`; (b) an absolute URL `http://localhost:8080/api/events/{eventId}/cover`.
Chosen: (a), the path, since the app cannot know the host the graders use. Tests that GET it will prefix their base URL either way.

**A4. Refund ledger entries when an event is cancelled.** "refunds every one of them that was paid for (with ledger entries and `order.refunded` webhooks)".
Readings: (a) one `refund` entry and one `order.refunded` per affected paid order; (b) one per ticket.
Chosen: (a), matching "Each refund writes one `refund` ledger entry" for normal refunds. The summary totals are the same either way.

**A5. Zero-amount refunds.** A free order (total 0) is `paid` with no `payment` entry. Refunding its tickets:
Readings: (a) allowed, writes a `refund` entry of 0 and fires `order.refunded`; (b) allowed, no ledger entry.
Chosen: (a): "Each refund writes one `refund` ledger entry" has no exception, and the summary is unchanged.

**A6. Ticket `code` visibility.** The spec only says codes never go in webhooks.
Chosen: the code is returned to the buyer (order responses, `GET /api/me/tickets` for the holder) and is not in the attendee list or CSV export (CSV columns are fixed and exclude it). Staff check in with the code the attendee shows.

**A7. Size limit for JSON bodies (413).** Only uploads have stated limits.
Chosen: JSON bodies over 1 MB return 413 `payload_too_large`; strings longer than a field's limit return 400 `validation_error`.

## Decided without asking (recorded in DECISIONS.md)

- **Expiry is enforced on read and by a sweeper.** Any read or write of a pending order past `expires_at` sees it as `expired` and its inventory is released in the same transaction; a background sweeper also expires orders within about a second, so waitlist promotion happens without a read.
- **Free orders:** created `paid` with tickets, `expires_at` null.
- **Pending orders:** `201 {order, tickets: []}`; tickets are issued on payment.
- **Refunds need `Idempotency-Key`** with the same rules as orders ("idempotent in the same way as orders"): missing or malformed is 400.
- **Refund amount** is the price each ticket was bought at (stored on the ticket), not the ticket type's current price.
- **Idempotency body equality** for orders: the event id from the path plus the items, merged per ticket type and sorted. The same key on another event's path is a different body, so 409 `idempotency_conflict`. A replay returns the stored status and body as first sent.
- **Attendee name:** tickets carry `holder_name` (the buyer's name, or the name from the CSV row); `?q=` matches it or `holder_email`.
- **Waitlist position of someone not on the list** (never joined, left, or promoted): 404.
- **Waitlist joining on a draft or cancelled event:** 404; on a started event: 409 `sales_closed`; on a type with `remaining > 0`: 409 `not_sold_out`.
- **Waitlist promotion respects `remaining`:** a released unit is first offered to the waitlist; it only goes back on sale when the list is empty.
- **Webhook `events`** must be a non-empty list of the five known types, otherwise 400. A host that does not resolve is 400 at registration.
- **Webhook delivery retries** run from a durable outbox table, so delivery survives an app restart and each trigger is enqueued once in the same transaction as the change.
- **CSV export formula safety:** any cell starting with tab, carriage return or line feed, or whose first character after leading spaces and control characters is `=`, `+`, `-`, `@` or a full-width form of one, is prefixed with `'`, and every cell is quoted.
- **CSV import validation:** a row is invalid when the email is not a valid address, the name is empty, or `ticket_type` does not exactly match a ticket type name of this event (case-sensitive). Missing or wrong header row: 400 `validation_error`.
- **Ordering inside sales window:** the window is `sales_start <= now < min(sales_end, starts_at)`.
- **Unknown fields** in request bodies are ignored; wrong types are 400.
- **Pagination cursors** are opaque, server-issued and tamper-evident; anything else is 400.
- **Owner removing themselves** is allowed while another owner remains.
- **C-277 Orders hit by an event cancellation** end `refunded` (all their tickets are void). Checked-in tickets are voided and refunded there too, because the cancellation clause says "checked-in tickets included"; the `ticket_checked_in` rule (C-387) applies only to the refund route.
- **C-338 "A request that failed doesn't use up its key":** any non-2xx response (400, 402, 404, 409) is not stored, so the same key can be retried and does the work again.
- **C-401 `refunded_cents`** sums the price each voided ticket was bought at; complimentary tickets count 0.
- **C-303 `GET /api/me/tickets`** matches `holder_email` to the caller's email case-insensitively.
- **C-071 Cursors** are signed and bound to the list that issued them: a tampered cursor or one from another list is 400.
- **C-385 A ticket from another order** in a refund is 400 `validation_error`, as written.
- **C-416, C-423** If a promoted order expires or is cancelled and nobody else is waiting, the unit returns to public sale.
- **C-441 Cover of a draft or cancelled event** on the public route is 404, as for the event itself.
- **C-121 A non-member** creating or editing events gets 404 (non-member rule); a member without the right gets 403.
- **C-447, C-448 Check-in** with a code for another event, even in the same org, is 404 as written.
- **`order.paid` for free orders** (zero total, or a free waitlist promotion): it fires, since the order becomes `paid`. Ticket codes are never in the payload.
- **Independent ledger review** (fresh subagent, SPEC.md and clauses.json only): no uncovered testable sentence; under-split clauses were split into C-559 to C-571 (refund idempotency, held units in `quantity_below_sold`, PATCH range check, each omitted sales bound, cancel 404, summed lines against remaining, free promotion). Tests name one id per behaviour where the ledger has near-duplicates (C-041/C-187, C-087/C-093, C-102/C-182).
- **C-431** `imported` is the integer count of tickets created (never the tickets, which would hand codes to staff).
- **C-454, C-455 CSV header:** `email`, `name`, `ticket_type` once each, any order and case; extra columns allowed. A missing or wrong header is 400 `validation_error`.
- **CSV import and cover upload on a cancelled event:** 409 `event_cancelled`; allowed on a draft.
- **`user.email`** is returned as typed at registration; uniqueness and login compare it lower-cased.
- **Events readings:** `description` optional (stored `""`); local times `YYYY-MM-DDTHH:mm` (a trailing `:00` accepted, any offset or `Z` is 400); `sales_start`/`sales_end` ISO 8601, an offset converted to UTC, `null` on PATCH clears; `sales_end <= sales_start` is 400; titles and names 1 to 200 characters, description up to 10,000.
- **Malformed paths:** an over-long path id or one containing NUL is 404 (no resource can have it); NUL is dropped from query values.
- **Webhook host that does not resolve at registration** (organiser, 12:11 PM: "both are fine, you decide"): accepted (201). The spec rejects hosts that resolve to a blocked address; an unresolvable one resolves to nothing, and tests may register made-up hosts for list and delete checks. It is still checked at every delivery attempt, where an unresolvable or blocked host fails the attempt (`status_code` null) and is never contacted.
- **Owner-only routes on a sub-resource** (e.g. `DELETE /api/orgs/{orgId}/webhooks/{id}`), corrected at 12:37: SPEC.md fixes the order, "return the first that applies in this order: 401, 404, 403, 400, then 409". So org membership first (404 for a non-member), then the sub-resource's existence (404, staff included), then role (403 for staff on a sub-resource that exists). The earlier reading here (role before existence) contradicted that order and C-052 and is withdrawn.
- **Requests Node rejects before routing** (security pass): headers over Node's 16 KB limit are 413 `payload_too_large`; malformed HTTP (for example both `Content-Length` and `Transfer-Encoding`) and a request that is not complete within 60 seconds are 400 `validation_error`. All use the error format. The spec's status table has no 431 or 408, so the nearest listed status is used.
- **No per-client rate limit** beyond the login lockout: the spec asks only for the per-email lockout, and its load test runs 50 clients that may share one address.
- **No cap on webhooks per org or ticket types per event**: the spec sets none, and a hidden pagination test may create more than any cap we would pick. Deliveries are bounded instead (5 s timeout, 16 at once, response bodies never read).
