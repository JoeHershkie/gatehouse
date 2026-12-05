# Decisions

Judgment calls where the spec is silent. Each one was asked in the room where it could change a test; the organisers' answer is noted. The full list with the readings considered is in [docs/spec/ambiguities.md](docs/spec/ambiguities.md); design choices have decision records in [docs/adr/](docs/adr/README.md).

## Confirmed by the organisers
- **Login lockout boundary:** after 10 failed logins for an email within 60 seconds, the 11th attempt returns 429 `rate_limited`, even with the right password. Failures are counted per lower-cased email, whether or not the account exists.
- **Event cancellation refunds:** one `refund` ledger entry and one `order.refunded` webhook per affected paid order, not per ticket. Those orders end `refunded`.
- **Refunding a free order:** allowed; it writes a `refund` ledger entry of 0 and fires `order.refunded`.

## Ours to decide (organisers: "decide and record it")
- **Public routes ignore the `Authorization` header.** An invalid or expired token on `GET /api/events`, an event's detail or its cover is ignored, not a 401.
- **`cover_url` is a path:** `/api/events/{id}/cover`, since the app cannot know the host the client used.
- **Ticket codes are shown only to the buyer and the holder** (order responses, `GET /api/me/tickets`) and in the check-in response. Attendee lists, CSV export and webhooks never include them.
- **JSON bodies over 1 MB return 413 `payload_too_large`.**

## Other readings
- Pending orders return `tickets: []`; tickets are issued on payment. Free orders are created `paid`, with tickets, `expires_at: null`, and fire `order.paid`.
- Refunds require an `Idempotency-Key` with the same rules as orders. Any non-2xx response leaves the key unused.
- Expired orders: a pending order past `expires_at` reads as `expired` immediately, and a background sweeper expires due orders about once a second so waitlist promotion does not wait for a read.
- Refund amounts use the price each ticket was bought at.
- Cursors are signed and bound to the list that issued them; a tampered cursor or one from another list is 400.
- `GET /api/me/tickets` matches `holder_email` case-insensitively.
- CSV export quotes every cell and prefixes a cell that starts with `=`, `+`, `-`, `@`, tab or carriage return with `'`.
- Unknown request fields are ignored; strings are never coerced to numbers.
