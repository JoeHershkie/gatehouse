# Lane: door

- Goal: check-in that admits a code exactly once, the attendee list and search, CSV import and formula-safe CSV export, and cover images, as SPEC.md "API: check-in, attendees, CSV and cover images" states.
- Owns: `src/modules/door/` `tests/unit/door/` `tests/db/door/`
- Reads: docs/spec/SPEC.md (that section; Domain model and roles), docs/spec/contract.md, docs/spec/ambiguities.md (A6), src/shared/ (outbox.ts, serialize.ts ticket/event, access.ts, pagination.ts, validate.ts, app.ts MULTIPART_FILE_LIMIT), db/migrations/001_schema.sql (tickets, ticket_types counters, events.cover_content_type, event_covers).
- Acceptance: every conformance test naming a clause in that section passes; `make verify` green; unit tests for the CSV export escaping and for PNG/JPEG detection by magic bytes.
- Out of scope: orders and refunds.
- Notes:
  - Check-in is a single conditional update (`valid` to `checked_in`), so two scanners at once give one 200 and one 409 `already_checked_in`; void is 409 `ticket_void`; unknown code or another event's ticket is 404. Enqueue `ticket.checked_in` (ticket without code) in the same transaction.
  - Attendee search escapes `%`, `_` and the escape character before a case-insensitive substring match on holder name or email. The list never includes ticket codes and is on the p95 path (10,000 tickets).
  - CSV import: multipart field `file`, UTF-8, header `email,name,ticket_type`. Size and row limits are 413 `payload_too_large` before any work. Lock the affected ticket type rows (by id) and refuse the whole import with 409 `sold_out` if valid rows exceed `remaining`; otherwise issue comp tickets (price 0, no order, no ledger) and increment `issued`.
  - CSV export: every ticket of the event, every status, columns as SPEC.md, `text/csv`. Quote every cell; prefix cells starting with `=`, `+`, `-`, `@`, tab or carriage return with `'`.
  - Covers: content sniffed from bytes (PNG and JPEG signatures only), over 5 MB is 413, stored in `event_covers` with `events.cover_content_type` set in the same transaction. `GET /api/events/{eventId}/cover` is public (already in PUBLIC_ROUTES) for published events only, served with the stored type and `X-Content-Type-Options: nosniff`.
- ADR: 0300-0349

## Follow-up T1 (from triage, Gemini audit 12:29 items 10 and 12)
- CSV import: a data row with a NUL byte (`\x00`) in any cell makes the whole import 400 (Postgres 22021 on the batch insert), where SPEC says invalid rows are skipped and reported. Report such a row in `errors` with its row number and import the rest.
- Check-in with a `code` containing a NUL byte is 400; no ticket can have that code, so it is 404 `not_found`, like an unknown code.
- A database test for each that fails before the change. Same Owns as above.

## Twist 1 (Addendum A, teams; lead contract land)
- The lead moves `staffEvent` in `src/modules/door/scope.ts` onto the policy in `src/shared/access.ts` (staff in a team who do not cover the event get 404 on check-in, attendees, CSV import and export, and cover upload). Nothing else changes in this lane. Acceptance: C-611 to C-614 and C-670 pass once the teams module lands; your tests stay green.
- Update (lead, 13:17): the contract is on main (69947e6, ADR 0005): `orgAccess`, `requireVisibleEvent`, `visibleEventsSql`, `ledEventsSql`, `requireRefundRight`, `requireOwnerOrLead`, `requireOrgOwner`, `managesTeam`, `mayCreateEventInTeam`, `mayMoveEvent` in `src/shared/access.ts`; `enqueueWebhookEvent` already takes the event id at every caller. To land Teams sooner, THIS LANE moves its own call sites listed above onto those functions (not the lead), with database tests through `addTeamMember`, `buildTeam`, `setEventTeam` in `src/shared/builders.ts`. `requireMember` and `requireOwner` stay until every lane has moved. Do this first, then any open follow-ups below it.

## Twist 2 (Addendum B): seats in check-in, attendees and CSV
Start after the lead's contract land ("Contract: Addendum B" on main). Contract: docs/spec/contract.md "Twist 2". Same Owns.
- No lead edits in your code. `door/attendees.ts` selects an explicit column list: add `seat` and the ticket money and transfer columns, or the serializer emits them as missing.
- Check-in response and attendee list items carry `seat` (the ticket serializers already include it; check any explicit column list selects `seat` and the money columns) (C-825, C-826).
- CSV export: columns `ticket_id, email, name, ticket_type, seat, status, checked_in_at` (C-827); `seat` empty for unseated tickets; current holder (C-859, C-860).
- CSV import: a row for a seated ticket type is invalid and reported in `errors` (C-823); comp tickets keep price, fee, tax and `refunded_cents` 0 (column defaults; C-771).
- Check-in with a code a transfer replaced is 404 like any unknown code (C-848); the transfer lane changes the code, so no change is expected here, only a database test.

## Follow-up T2 (triage, 14:58; gates.needs 6): attendee items carry every Addendum B ticket field (done in 651daa0)
- On main the attendee list items have no `seat`, `price_paid_cents`, `fee_cents`, `tax_cents`, `refunded_cents` or `transfer_count`: `attendees.ts` selects an explicit v1 column list, and `serializeTicketNoCode` drops the missing ones. This is the Twist 2 bullet above, confirmed by the gates lane on a stack at 06eeb06. Select every `TicketRow` column in the attendee list, the check-in response and the export (seat column, C-825 to C-827), with a database test that reads each field back.

## Follow-up T3 (triage, 15:08; gates.needs 7): flaky land gate in `tests/db/door/upload-limits.test.ts`
- Under a load average around 35, "oversized uploads over real sockets always get the 413 error body, even many at once" saw 59 of 60 uploads answer 413 and one `fetch failed ... ECONNRESET`, which failed `make verify` for a lane that never touched door. A reset while the client is still sending an oversized body is a known race when the server replies and closes. Make the test hold on a busy machine without weakening it: count a reset that happens while the client is still sending as its own outcome, and assert that every completed reply is the 413 error body and that the app logs no 5xx. Draining the body before replying 413 is the other option, if the cap still holds. Run the test 20 times in a loop under load before you land.

