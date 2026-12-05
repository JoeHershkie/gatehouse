# Lane: transfers

- Goal: ticket transfers, as SPEC.md "Addendum B / 4. Ticket transfers" states: the two holder routes, a new code on every transfer, the `ticket.transferred` webhook, and exactly one winner in every race with check-in, refund and another transfer.
- Owns: `src/modules/transfers/` `tests/unit/transfers/` `tests/db/transfers/`
- Reads: docs/spec/SPEC.md (Addendum B, section 4), docs/spec/contract.md ("Twist 2"), docs/spec/ambiguities.md ("Addendum B", D2, D5, D6), src/shared/ (serialize.ts `serializeTicket`, `serializeTicketNoCode`, outbox.ts `enqueueWebhookEvent`, ids.ts `newTicketCode`, validate.ts email rule, errors.ts), src/modules/door/checkin.ts (the conditional UPDATE pattern), db/migrations/003_addendum_b.sql (`tickets.transfer_count`).
- Acceptance: conformance clauses C-828 to C-855 and C-859 to C-865 pass; database tests for transfer vs check-in, transfer vs refund and transfer vs transfer (exactly one winner, the loser gets the error the spec names); `make verify` green.
- Out of scope: code visibility in order reads (lane orders), attendee lists and CSV (lane door), refunds (lane money).
- Notes:
  - Routes (new module `src/modules/transfers/index.ts`, auto-discovered, `auth: "user"`): `POST /api/tickets/{ticketId}/transfer` and `GET /api/tickets/{ticketId}`. The ownership check is in the query: `WHERE id = $1 AND lower(holder_email) = lower($callerEmail)`; no row is 404, for every other caller including the buyer after a transfer and org owners (D6).
  - The transfer is one conditional statement: `UPDATE tickets SET holder_email = $to, code = $new, transfer_count = transfer_count + 1 WHERE id = $1 AND status = 'valid' AND lower(holder_email) = lower($caller) AND transfer_count < 3 AND <event published and not started> RETURNING *`. Zero rows: re-read the ticket (not the holder any more 404; void 409 `ticket_void`; checked in 409 `ticket_checked_in`; event closed 409 `transfer_closed`; count 3 409 `transfer_limit_reached`, in that order, D5). Body checks (400) come before the 409s.
  - In the same transaction, `enqueueWebhookEvent(c, orgId, "ticket.transferred", serializeTransfer(row, fromEmail, toEmail), eventId)` (`src/shared/serialize.ts`, D2). The response is `{ ticket }` without `code` (the caller no longer holds it); `GET` returns it with `code`.
  - The old code dies because the row's code changes: check-in already answers an unknown code with 404.
- ADR: 0700-0749

## Follow-up T1 (triage, 15:12; cloud audit of Addenda A and B at f085f2f, item 1, low): the new holder's name moves with the ticket
- The transfer UPDATE changes `holder_email` and leaves `holder_name`, so the attendee list, its `?q=` search, check-in and the CSV export show the old holder's name next to the new holder's email. In the same conditional UPDATE, set `holder_name` to the name of the user whose `email_lower` is `lower(to_email)`, or `''` when no account has that email. It stays one statement, so the race guarantees in ADR 0700 hold. Database test: transfer to a registered user (their name), and to an unregistered email (empty), then read the attendee list. Write the reading in `tasks/transfers.needs.md` for the lead's ambiguities.md.
- Note (triage, 15:53): ADR 0700 records "`holder_name` is kept on transfer" as a reading. T1 replaces that reading, so update ADR 0700 in the same change.
