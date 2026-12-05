# 0152. Seated ticket types are created whole from their labels and never change shape

## Status
Accepted, 2026-12-05 14:30. Trigger: Addendum B (spec v3), "Reserved seats" and "Fees and tax".

## Context
"A ticket type can be **seated**. Create it with `seats`: a list of 1 to 5,000 seat labels, instead of `quantity`." "Its `quantity` is the number of seats." "They are unique within the ticket type, and orders match them, ignoring case." "Sending both `seats` and `quantity`, or neither, returns 400." "Seats can't be changed after the ticket type is created. `PATCH` with `seats` or `quantity` on a seated ticket type returns 400." Fees (`fee_cents`, per ticket type) and tax (`tax_rate_bps`, per event) are new settable fields that orders copy at creation.

## Decision
- A create body is reduced to one inventory value before any write: `{seated: false, quantity}` or `{seated: true, quantity: seats.length, seats}`. Both, neither, a bad label, more than 5,000 labels or two labels equal ignoring case is 400 `validation_error`, after the 404 and 403 checks and before 409 `event_cancelled`.
- The ticket type row and its seat rows (via the seats lane's `createSeats`) are inserted in one transaction that holds the event row `FOR SHARE`, so a type is never visible without its seats, and a concurrent cancel is still seen. The unique index on `(ticket_type_id, lower(label))` backs the duplicate check.
- `seated` and the seat count are fixed at creation. `PATCH` refuses `seats` on every type (an unseated type cannot become seated) and `quantity` on a seated type, even when the value is unchanged. Every other field, including `fee_cents`, stays editable.
- `remaining` stays `quantity - reserved - issued` from the row (ADR 0002 counters); the seats lane keeps the counters in step with the seat rows, so it equals the available seats.
- `tax_rate_bps` is an ordinary edit field of an event: a PATCH carrying it on a cancelled event is 409. Changing a fee, price or tax rate writes only the type or event row; orders keep the unit money stored on their items.

## Alternatives rejected
- Counting `available` seat rows for `remaining`: one more query or join per ticket type on the public detail and list, which are on the p95 path.
- Allowing `PATCH` to add seats: the spec forbids it, and it would race with seat holds.

## Consequences
A seated type with 5,000 labels is one ticket type insert and one set-based seat insert. Converting a type between seated and unseated means a new ticket type.

## Held by
`tests/unit/events/schemas.test.ts` (ranges, labels, both or neither, PATCH refusals), `tests/db/events/routes.test.ts` (seat rows written, nothing written on a 400, 5,000 labels, cancelled event order of checks, public responses carry `fee_cents`, `seated`, `tax_rate_bps`).
