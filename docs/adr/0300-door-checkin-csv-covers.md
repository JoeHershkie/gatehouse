# 0300. Check-in as one conditional update; CSV import all-or-nothing on stock; covers sniffed and stored in Postgres

## Status
Accepted, 2026-12-05 13:00. Trigger: initial spec.

## Context
"If two scanners submit the same code at the same moment, exactly one gets 200." "If the valid rows need more tickets than `remaining` for any ticket type, the whole import is rejected with 409 `sold_out` and nothing is created." "PNG and JPEG only, detected from the file contents, not the filename or `Content-Type`." The spec leaves the shape of `imported`, the header strictness and cancelled events open.

## Decision
- Check-in is `UPDATE tickets SET status = 'checked_in' ... WHERE code AND event_id AND org_id AND status = 'valid'`. A second writer blocks on the row, re-reads it and matches nothing; a follow-up read tells 404, `already_checked_in` and `ticket_void` apart. `ticket.checked_in` is enqueued in the same transaction, without the code.
- Attendee search escapes `\`, `%` and `_` and uses `ILIKE ... ESCAPE '\'` on holder name or email. The cursor is bound to the event and a hash of `q`.
- CSV import: UTF-8 is decoded strictly (a BOM is allowed), the header must name `email`, `name` and `ticket_type` once each, in any order and any case; extra columns are allowed. A row with a different column count, an invalid email, an empty name or a ticket type name that is not an exact (case-sensitive) name of this event is reported in `errors` with its data row number. Size (1,048,576 bytes) and row (1,000) limits are checked before any database work. `imported` is the number of tickets created. The affected ticket type rows are locked `FOR NO KEY UPDATE` in id order, and the event row `FOR SHARE` so a concurrent cancellation cannot leave valid tickets on a cancelled event.
- Importing into, or uploading a cover for, a cancelled event is 409 `event_cancelled`, following "Editing ... a cancelled event ... returns 409 `event_cancelled`".
- CSV export: every cell, header included, is double-quoted; a cell starting with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'`. Lines end in `\n`.
- Covers: the first bytes decide (`89 50 4E 47 0D 0A 1A 0A` is PNG, `FF D8 FF` is JPEG). Bytes live in `event_covers`, and `events.cover_content_type` is set in the same transaction. The public route serves only published events, with the stored type, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'`.

## Alternatives rejected
- `SELECT ... FOR UPDATE` then update for check-in: two statements where one does the job.
- `imported` as a list of tickets: the response would carry ticket codes to staff, who should scan them from attendees (A6).
- Covers on disk or object storage: one more volume to persist and back up for a few megabytes per event.

## Consequences
Covers add up to 5 MB per event to the database. A spec change asking for strict column order or a list in `imported` touches only `src/modules/door/csv.ts` and `import.ts`.

## Held by
`tests/db/door/door.test.ts` (concurrent check-in, sold-out import creates nothing, 413 limits, cover sniffing), `tests/unit/door/csv.test.ts`, `tests/unit/door/image.test.ts`.
