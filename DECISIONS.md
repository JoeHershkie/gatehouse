# Decisions where the spec is silent

The spec asks for every judgment call made where it is silent. Each entry gives the question, the choice and the reason. The full readings considered for each are in [docs/spec/ambiguities.md](docs/spec/ambiguities.md); design choices with wider reach have a record in [docs/adr/](docs/adr/README.md).

The rule behind most choices: build to the reading a literal test author would pick from the spec text. The questions that could change a hidden test were asked in the room (answers relayed at 11:24 AM ET). Rows marked **Confirmed** match the organisers' answer; rows marked **Ours** are ones the organisers told every team to decide and record.

## Auth and accounts

| Question | Choice | Reason |
|---|---|---|
| An `Authorization` header with a scheme other than Bearer, or a bare token | 401 `unauthenticated`, like a missing token. | "Authenticated requests send `Authorization: Bearer <token>`." |
| A login with an email longer than any account can have | The same 401 as any failed login, and no failure is recorded. | A failed login must look the same whatever the email; storing a 12 KB key would fail. |
| Staff removing themselves from an org | 403. | Managing members is owner-only and the spec has no leave route. |
| An `Authorization` header with a scheme other than Bearer, or a bare token | 401 `unauthenticated`, like a missing token. | "Authenticated requests send `Authorization: Bearer <token>`." |
| A login with an email longer than any account can have | The same 401 as any failed login, and no failure is recorded. | A failed login must look the same whatever the email; storing a 12 KB key would fail. |
| Staff removing themselves from an org | 403. | Managing members is owner-only and the spec has no leave route. |
| How password length is counted | In characters, not bytes; all 1,024 characters are compared, with no 72-byte truncation. | "Passwords are 10 to 1,024 characters." |
| "More than 10 failed logins within 60 seconds": is the 11th attempt already 429? | Yes. Attempts 1 to 10 fail with 401; the 11th returns 429 `rate_limited`, even with the right password. Failures are counted per email (case-insensitive), whether or not the user exists, in a sliding 60 s window. A 429 attempt is not itself counted. | **Confirmed.** Counting unknown emails too keeps login from revealing which emails exist. |
| Concurrent wrong passwords for one email | Each attempt reserves its failure under a per-email lock before the password is checked, so 20 concurrent wrong passwords give exactly 10 × 401 and 10 × 429. A correct password removes its reservation. | Without the lock, every concurrent attempt sees fewer than 10 failures and the limit leaks. [ADR 0100](docs/adr/0100-identity-passwords-and-lockout.md) |
| Which password hash | Node's built-in scrypt (N=2^15, r=8, p=1, 16-byte salt), compared in constant time; a login for an unknown email verifies against a dummy hash so both paths take as long. | The spec allows bcrypt, scrypt or argon2; scrypt needs no native package. [ADR 0100](docs/adr/0100-identity-passwords-and-lockout.md) |
| `user.email` casing | Returned as typed at registration; uniqueness and login compare it lower-cased. | "Email comparison is case-insensitive" constrains comparison, not storage. |
| Name and email limits | User and org `name`: 1 to 200 characters, not blank. `email`: at most 254 characters, shaped `local@domain.tld` with no spaces. Login does not validate the email's shape: any string is just a failed login. Adding a member with an email no user has is 404 whatever its shape. | 254 is the longest address SMTP allows; login must not reveal anything about the email. |
| Two owners demote or remove each other at the same moment | The change runs under a lock on the org row; one succeeds and the other gets 409 `last_owner`. | The spec names `last_owner` for this race; re-checking the caller's role first would give the loser 403 instead. [ADR 0101](docs/adr/0101-identity-last-owner.md) |
| Public "no auth" routes sent an invalid or expired token | The header is ignored and the request is served as anonymous. | **Ours.** "Anyone, no auth" routes never read the header. |
| May an owner remove themselves? | Yes, while another owner remains; otherwise 409 `last_owner`. | The only stated limit is that an org always keeps one owner. |
| A non-member creates or edits an event in an org | 404, not 403. | The non-member rule ("A non-member gets 404 for anything inside an org") applies before the role rule. |

## Requests and lists

| Question | Choice | Reason |
|---|---|---|
| Order of checks on owner-only routes under an org resource (a webhook, an order to refund, an event to cancel) | Org membership (404), then the resource's existence in that org (404, staff included), then role (403 for staff on a resource that exists). | The spec's order is 401, 404, 403, 400, 409. |
| Body fields that name another org, event or user (`org_id`, `user_id`, `role`, `status` on create or `PATCH`) | Ignored: the path and the token decide ownership. Query parameters naming another org or user never widen a list. | Unknown fields are ignored, and ownership never comes from the client. |
| Requests rejected before routing | Headers over Node's 16 KB limit are 413 `payload_too_large`; malformed HTTP (for example both `Content-Length` and `Transfer-Encoding`) and a request not complete within 60 seconds are 400 `validation_error`. All use the error format. | The spec's status table has no 431 or 408, so the nearest listed status is used. |
| Rate limits beyond the login lockout | None per client. | The spec asks only for the per-email lockout, and its 50-client load test may come from one address. |
| Caps on webhooks per org or ticket types per event | None. Each delivery is bounded instead: 5 s timeout, 16 at once, response bodies never read. | The spec sets none, and a hidden pagination test may create more than any cap we would pick. |
| Order of checks on owner-only routes under an org resource (a webhook, an order to refund, an event to cancel) | Org membership (404), then the resource's existence in that org (404, staff included), then role (403 for staff on a resource that exists). | The spec's order is 401, 404, 403, 400, 409. |
| Body fields that name another org, event or user (`org_id`, `user_id`, `role`, `status` on create or `PATCH`) | Ignored: the path and the token decide ownership. Query parameters naming another org or user never widen a list. | Unknown fields are ignored, and ownership never comes from the client. |
| Requests rejected before routing | Headers over Node's 16 KB limit are 413 `payload_too_large`; malformed HTTP (for example both `Content-Length` and `Transfer-Encoding`) and a request not complete within 60 seconds are 400 `validation_error`. All use the error format. | The spec's status table has no 431 or 408, so the nearest listed status is used. |
| Rate limits beyond the login lockout | None per client. | The spec asks only for the per-email lockout, and its 50-client load test may come from one address. |
| Caps on webhooks per org or ticket types per event | None. Each delivery is bounded instead: 5 s timeout, 16 at once, response bodies never read. | The spec sets none, and a hidden pagination test may create more than any cap we would pick. |
| Size limit for JSON bodies | Bodies over 1 MB return 413 `payload_too_large`. Strings longer than a field's limit return 400 `validation_error`. | **Ours.** Only uploads have stated limits; a bound keeps huge input from reaching the app. |
| Unknown fields in a request body | Ignored. Wrong types are 400 `validation_error`; strings are never coerced to numbers. | "Survive unexpected fields with a 4xx, never a 500" does not require rejecting them. |
| What is a cursor "the server didn't issue"? | Cursors are opaque, signed and bound to the list that issued them. A tampered cursor or one from another list is 400. | A cursor must not let a caller jump into data it could not list. |

## Events

| Question | Choice | Reason |
|---|---|---|
| Events in the past | Can be created and published. | The spec forbids neither, and "already started" rules need such events. |
| Changing an event's `timezone` | The local wall-clock times are kept and the UTC instants recomputed; if a stored local time does not exist in the new zone, 400 `invalid_local_time`. | The local times are what the organiser typed. [ADR 0150](docs/adr/0150-events-local-time-resolution.md) |
| Public `GET /api/events/{id}` of a draft, with the owner's token | 404. | Public routes ignore the token, and drafts are 404 there. |
| Required fields when creating an event | `title`, `timezone`, `starts_at_local` and `ends_at_local`; `description` may be omitted and is stored as `""`. | A fixture that leaves out the description still creates an event. |
| Format of local times | `YYYY-MM-DDTHH:mm`; a trailing `:00` is accepted and echoed back without it. Any offset or `Z` is 400 `validation_error`. | "Wall-clock times with no offset." |
| Format of `timezone` | An IANA zone name, stored as sent; offsets such as `+03:00` are 400. | "`timezone` is an IANA name." |
| Format of `sales_start` and `sales_end` | ISO 8601 date-times; an offset is converted to UTC and no offset is read as UTC. On `PATCH`, `null` clears the bound. `sales_end <= sales_start` is 400 `validation_error`. | The spec calls them UTC timestamps and lets either be omitted. |
| String limits on events | `title` and ticket type `name`: 1 to 200 characters, not blank. `description`: up to 10,000. | Bounds keep huge strings a 400, never a 500. |
| A `PATCH` that is both invalid and blocked | 400 checks (including a resulting `ends_at <= starts_at`) come before 409 `event_cancelled` and `quantity_below_sold`. | The spec's order is 400 before 409. |
| A body sent to `publish` | Ignored. | The route takes no body. |
| Shape of `cover_url` | A path, `/api/events/{eventId}/cover`, or null. | **Ours.** The app cannot know the host the graders reach it on; the organisers' tests fetch whatever `cover_url` returns. |
| Cover of a draft or cancelled event on the public route | 404, as for the event itself. | Draft and cancelled events are 404 on public routes. |

## Orders, payments and refunds

| Question | Choice | Reason |
|---|---|---|
| When does an unpaid order expire? | At whichever comes first: a pay, cancel or read of that order, a new order on the same ticket types (it reclaims due holds before checking stock), or the sweeper, which runs every second. Lists show such an order as `expired` before the sweeper writes it. | "Paying after `expires_at` returns 409 even if the order still shows `pending` a moment later" needs the check on access; waitlist promotion needs the sweeper. [ADR 0200](docs/adr/0200-orders-locking-idempotency-expiry.md) |
| Response for a pending order | `201 {order, tickets: []}`. Tickets are issued on payment. | "A successful payment issues one ticket per unit bought." |
| `expires_at` of a free order | null. It is created `paid` with its tickets and fires `order.paid`, as does a free waitlist promotion. | A paid order holds nothing, and it did become `paid`. |
| Ordering window | Open while `sales_start <= now < min(sales_end, starts_at)`. | "Sales always close when the event starts." |
| Order of `items` in a response | Merged per ticket type and sorted by ticket type id. | Lines for the same type are added together, so the request's line order cannot be kept. |
| The pay body | A missing `card_number` is 400 `validation_error`; any card other than the two test cards is 400 `invalid_card`. Checks run 404 or 403, then 400, then 409 `invalid_order_state` (expired included), then 402 `payment_declined`. | The spec's error order, with the decline last because it needs a valid pending order. |
| What makes two order bodies "the same" for idempotency? | The event id from the path plus the items, merged per ticket type and sorted. The same key on another event's path is a different body (409 `idempotency_conflict`). A replay returns the stored status and body as first sent. | "Line order and how lines are split don't make a body different." |
| Which failures leave an idempotency key unused? | Any non-2xx response (400, 402, 404, 409) is not stored, so the same key can be retried and does the work. | "A request that failed doesn't use up its key." |
| Do refunds need `Idempotency-Key`? | Yes, with the same rules as orders; missing or malformed is 400. | "Refunds are idempotent in the same way as orders." |
| Refund amount per ticket | The price the ticket was bought at, stored on the ticket, not the ticket type's current price. | A later price change must not change what a buyer gets back. |
| A ticket from another order in a refund | 400 `validation_error`. | The spec says 400 and names no more specific code. |
| Refunding a `pending`, `cancelled` or `expired` order | 409 `invalid_order_state`, whatever `ticket_ids` holds. | Such orders have no tickets, so a ticket check first would make the 409 unreachable. [ADR 0250](docs/adr/0250-money-locking-and-check-order.md) |
| Refunding tickets of a fully `refunded` order | 409 `already_refunded`. | Every one of its tickets is void. |
| Repeated or missing ids in `ticket_ids` | Repeats count once, and the response lists the ids de-duplicated in request order. An empty list is 400. | Refunding a ticket twice in one request cannot mean anything else. |
| Several failing tickets in one refund | A ticket outside the order (400) wins; otherwise the first failing ticket in request order decides between `already_refunded` and `ticket_checked_in`. | 400 comes before 409; among 409s, request order is the only stable rule. |
| Pending orders when their event is cancelled | A pending order whose hold already lapsed ends `expired`; the others end `cancelled`. | The lapsed one had already expired in substance. |
| Refunding a free order | Allowed. It writes a `refund` ledger entry of 0 and fires `order.refunded`. | **Confirmed.** "Each refund writes one `refund` ledger entry" has no exception; the summary is unchanged. |
| Ledger entries when an event is cancelled | One `refund` entry and one `order.refunded` per affected paid order, not per ticket. | **Confirmed.** Matches "Each refund writes one `refund` ledger entry"; the totals are the same either way. |
| Orders hit by an event cancellation | They end `refunded`, checked-in tickets included. | The cancellation rule says "checked-in tickets included"; the `ticket_checked_in` refusal applies only to the refund route. |
| What counts in `refunded_cents` | The bought price of every ticket voided by a refund or a cancellation; complimentary tickets count 0. | "The total price of every ticket voided by a refund or an event cancellation." |

## Tickets, attendees and CSV

| Question | Choice | Reason |
|---|---|---|
| Who sees a ticket's `code`? | The buyer (order responses), the holder (`GET /api/me/tickets`) and the check-in response. It is not in the attendee list, the CSV export or webhooks. | **Ours.** Staff check in with the code the attendee shows; the CSV columns are fixed and exclude it. |
| Which name does `?q=` search? | Each ticket carries `holder_name`: the buyer's name, or the name from the CSV row. `?q=` matches it or `holder_email`. | The spec searches "by name or email" but defines no ticket name field. |
| `GET /api/me/tickets` email match | Case-insensitive. | User emails are case-insensitive. |
| Check-in with a code from another event in the same org | 404. | "An unknown code, or a ticket for a different event, returns 404." |
| Making the CSV export safe to open in a spreadsheet | Every cell, header included, is double-quoted. A cell is prefixed with `'` when it starts with tab, carriage return or line feed, or when its first character after leading spaces and control characters is `=`, `+`, `-`, `@` or a full-width form of one. Lines end in `\n`. | Spreadsheets also evaluate a formula behind leading whitespace or written with full-width signs (Gemini audit, 12:29). [ADR 0300](docs/adr/0300-door-checkin-csv-covers.md) |
| CSV import header row | It must name `email`, `name` and `ticket_type` once each, in any order and any case; extra columns are allowed. A missing or wrong header is 400 `validation_error`. | The spec names the columns but not their order. [ADR 0300](docs/adr/0300-door-checkin-csv-covers.md) |
| Invalid CSV import rows | A row is invalid when its column count differs from the header, the email is not a valid address, the name is empty, or `ticket_type` is not an exact (case-sensitive) name of a ticket type of this event. | The spec names the columns but not the row rules. |
| What `imported` holds | The number of tickets created. | A list of tickets would hand ticket codes to staff. |
| Import or cover upload on a cancelled event | 409 `event_cancelled`; both are allowed on a draft. | "Editing ... a cancelled event ... returns 409 `event_cancelled`." |

## Waitlist

| Question | Choice | Reason |
|---|---|---|
| Order of checks when joining | 404 (event not published, or the type is not in this event), then 409 `sales_closed`, then 409 `not_sold_out`, then 409 `already_on_waitlist`. | 404 before 409; the rest follow the spec's sentence order. |
| A unit released after the event has started | Nobody is promoted; it returns to stock, which is no longer on sale. Promotion also needs the event to be published. | Nobody can buy for a started event, so a promotion would hold an unpayable order. |
| Webhooks for a free promotion | `waitlist.promoted`, then `order.paid`, both with `{order}`. | The order is promoted and becomes paid in one step. |
| Position of someone not on the list (never joined, left, or promoted) | 404. | "404 if not on the list." |
| Joining the waitlist of a draft, cancelled or started event | Draft or cancelled: 404. Started: 409 `sales_closed`. A type with `remaining > 0`: 409 `not_sold_out`. | Draft and cancelled events do not exist publicly; a started event has closed sales. |
| A promoted order expires or is cancelled and nobody else waits | The unit returns to public sale. | "Released inventory goes back on public sale only when the waitlist is empty." |

## Webhooks

| Question | Choice | Reason |
|---|---|---|
| Duplicate entries in `events`; the stored `url` | Duplicates are accepted and stored once, in first-seen order. The URL is stored exactly as sent. | Neither changes what is delivered. |
| URLs with credentials (`http://user:pw@host/`) | 400. | Credentials in a webhook URL would be stored and listed in plain text. |
| An attempt refused at delivery time by the address block | Recorded as a failed attempt with `status_code: null` and retried on the normal schedule. | It is a delivery with no response. |
| Which addresses are blocked | Unspecified, loopback, RFC 1918, carrier-grade NAT, link-local, known cloud metadata addresses, IPv6 unique-local and site-local, multicast, reserved ranges, and any IPv4 address embedded in an IPv6 one. Documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32) are not blocked. | Everything that could reach an internal service is blocked; documentation ranges reach nothing. [ADR 0350](docs/adr/0350-webhooks-delivery-and-ssrf.md) |
| DNS rebinding | Each delivery resolves the host once, checks every address, and connects to the address it checked. | A second lookup at connect time would let a rebinding host through. [ADR 0350](docs/adr/0350-webhooks-delivery-and-ssrf.md) |
| Validating the `events` list | It must be a non-empty list of the five known event types, otherwise 400. | Subscribing to nothing, or to an unknown type, can never deliver. |
| A webhook host that does not resolve at registration | Accepted, unless its name marks it internal (`localhost`, cloud metadata names, `.internal`, `.local` and similar suffixes, or a wildcard-DNS name embedding a blocked address such as `10.0.0.1.nip.io`), which is 400. Every delivery resolves it again and fails the attempt while it does not resolve or resolves to a blocked address. | A grader's container may have no outbound DNS, and the block is enforced again at every delivery. [ADR 0351](docs/adr/0351-webhooks-unresolvable-hosts.md) |
| An unresolvable name that looks like an allowed host (for example a lookalike of a `WEBHOOK_ALLOWED_HOSTS` entry) | 400 at registration. | Only exact matches are exempt from the block. |
| An unresolvable name that looks like an allowed host (for example a lookalike of a `WEBHOOK_ALLOWED_HOSTS` entry) | 400 at registration. | Only exact matches are exempt from the block. |
| How retries survive a restart | Deliveries are written to a durable outbox table in the same transaction as the change that triggers them, and a worker sends and retries from it. | "Exactly one logical delivery per subscribed webhook, even across a restart of the app." |
