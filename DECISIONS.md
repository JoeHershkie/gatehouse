# Decisions where the spec is silent

The spec asks for every judgment call made where it is silent. Each entry gives the question, the choice and the reason. The full readings considered for each are in [docs/spec/ambiguities.md](docs/spec/ambiguities.md); design choices with wider reach have a record in [docs/adr/](docs/adr/README.md).

The rule behind most choices: build to the reading a literal test author would pick from the spec text. The questions that could change a hidden test were asked in the room (answers relayed at 11:24 AM ET). Rows marked **Confirmed** match the organisers' answer; rows marked **Ours** are ones the organisers told every team to decide and record.

## Auth and accounts

| Question | Choice | Reason |
|---|---|---|
| "More than 10 failed logins within 60 seconds": is the 11th attempt already 429? | Yes. Attempts 1 to 10 fail with 401; the 11th returns 429 `rate_limited`, even with the right password. Failures are counted per email (case-insensitive), whether or not the user exists, in a sliding 60 s window. A 429 attempt is not itself counted. | **Confirmed.** Counting unknown emails too keeps login from revealing which emails exist. |
| Public "no auth" routes sent an invalid or expired token | The header is ignored and the request is served as anonymous. | **Ours.** "Anyone, no auth" routes never read the header. |
| May an owner remove themselves? | Yes, while another owner remains; otherwise 409 `last_owner`. | The only stated limit is that an org always keeps one owner. |
| A non-member creates or edits an event in an org | 404, not 403. | The non-member rule ("A non-member gets 404 for anything inside an org") applies before the role rule. |

## Requests and lists

| Question | Choice | Reason |
|---|---|---|
| Size limit for JSON bodies | Bodies over 1 MB return 413 `payload_too_large`. Strings longer than a field's limit return 400 `validation_error`. | **Ours.** Only uploads have stated limits; a bound keeps huge input from reaching the app. |
| Unknown fields in a request body | Ignored. Wrong types are 400 `validation_error`; strings are never coerced to numbers. | "Survive unexpected fields with a 4xx, never a 500" does not require rejecting them. |
| What is a cursor "the server didn't issue"? | Cursors are opaque, signed and bound to the list that issued them. A tampered cursor or one from another list is 400. | A cursor must not let a caller jump into data it could not list. |

## Events

| Question | Choice | Reason |
|---|---|---|
| Shape of `cover_url` | A path, `/api/events/{eventId}/cover`, or null. | **Ours.** The app cannot know the host the graders reach it on; the organisers' tests fetch whatever `cover_url` returns. |
| Cover of a draft or cancelled event on the public route | 404, as for the event itself. | Draft and cancelled events are 404 on public routes. |

## Orders, payments and refunds

| Question | Choice | Reason |
|---|---|---|
| When does an unpaid order expire? | On read and by a background sweeper. Any read or write of a pending order past `expires_at` sees it as `expired` and releases its inventory in the same transaction; the sweeper expires the rest within about a second, so waitlist promotion happens without a read. | "Paying after `expires_at` returns 409 even if the order still shows `pending` a moment later" needs the check on write; promotion needs the sweeper. |
| Response for a pending order | `201 {order, tickets: []}`. Tickets are issued on payment. | "A successful payment issues one ticket per unit bought." |
| `expires_at` of a free order | null. It is created `paid` with its tickets and fires `order.paid`, as does a free waitlist promotion. | A paid order holds nothing, and it did become `paid`. |
| Ordering window | Open while `sales_start <= now < min(sales_end, starts_at)`. | "Sales always close when the event starts." |
| What makes two order bodies "the same" for idempotency? | The event id from the path plus the items, merged per ticket type and sorted. The same key on another event's path is a different body (409 `idempotency_conflict`). A replay returns the stored status and body as first sent. | "Line order and how lines are split don't make a body different." |
| Which failures leave an idempotency key unused? | Any non-2xx response (400, 402, 404, 409) is not stored, so the same key can be retried and does the work. | "A request that failed doesn't use up its key." |
| Do refunds need `Idempotency-Key`? | Yes, with the same rules as orders; missing or malformed is 400. | "Refunds are idempotent in the same way as orders." |
| Refund amount per ticket | The price the ticket was bought at, stored on the ticket, not the ticket type's current price. | A later price change must not change what a buyer gets back. |
| A ticket from another order in a refund | 400 `validation_error`. | The spec says 400 and names no more specific code. |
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
| Making the CSV export safe to open in a spreadsheet | Every cell is quoted, and any cell starting with `=`, `+`, `-`, `@`, tab or carriage return is prefixed with `'`. | These are the characters that start a formula in Excel and Google Sheets. |
| Invalid CSV import rows | A row is invalid when the email is not a valid address, the name is empty, or `ticket_type` does not exactly (case-sensitively) match a ticket type name of this event. A missing or wrong header row is 400 `validation_error`. | The spec names the columns but not the row rules. |

## Waitlist

| Question | Choice | Reason |
|---|---|---|
| Position of someone not on the list (never joined, left, or promoted) | 404. | "404 if not on the list." |
| Joining the waitlist of a draft, cancelled or started event | Draft or cancelled: 404. Started: 409 `sales_closed`. A type with `remaining > 0`: 409 `not_sold_out`. | Draft and cancelled events do not exist publicly; a started event has closed sales. |
| A promoted order expires or is cancelled and nobody else waits | The unit returns to public sale. | "Released inventory goes back on public sale only when the waitlist is empty." |

## Webhooks

| Question | Choice | Reason |
|---|---|---|
| Validating the `events` list | It must be a non-empty list of the five known event types, otherwise 400. | Subscribing to nothing, or to an unknown type, can never deliver. |
| A webhook host that does not resolve at registration | 400. | The private-address check cannot pass for a host with no address. |
| How retries survive a restart | Deliveries are written to a durable outbox table in the same transaction as the change that triggers them, and a worker sends and retries from it. | "Exactly one logical delivery per subscribed webhook, even across a restart of the app." |
