# 0700. Transfers: one conditional UPDATE decides every race

## Status
Accepted, 2026-12-05. Trigger: Addendum B (spec v3), section 4 "Ticket transfers".

## Context
"The tests run transfers at the same moment as check-ins, refunds and other transfers of the same ticket. In every case, exactly one action wins, and the others fail as if it had already happened." The holder is "the authenticated user whose email matches the ticket's `holder_email`, ignoring case", and "Anyone else gets 404 on both routes". The precedence among refusals is reading D5 in `docs/spec/ambiguities.md`: 404, then 400, then `ticket_void`, `ticket_checked_in`, `transfer_closed`, `transfer_limit_reached`.

## Decision
- **The transfer is one statement.** `UPDATE tickets ... FROM events SET holder_email, code, transfer_count + 1, holder_name WHERE id AND lower(holder_email) = lower(caller) AND status = 'valid' AND transfer_count < 3 AND event published AND starts_at > now() RETURNING old.holder_email, new.*` (Postgres 18 `old`/`new` in `RETURNING`). Under read committed, a concurrent writer of the same ticket row makes this statement wait and then re-check its `WHERE` against the committed row, so the rival's outcome is what it sees:
  - check-in commits first: `status` is no longer `valid`, the transfer re-reads and answers 409 `ticket_checked_in`; transfer commits first: the check-in's `WHERE code = old` no longer matches, and check-in answers 404 as for any unknown code.
  - refund commits first: 409 `ticket_void`; transfer first: the refund locks the ticket after it and voids it for the new holder.
  - another transfer commits first: `holder_email` no longer matches the caller, so the re-read finds no held ticket: 404.
- **Zero rows means re-read and name the reason**, in a new statement (a fresh snapshot) in the same transaction. If the re-read finds nothing wrong (the event's start moved later between the two statements), the update is tried again, at most three times.
- **Precedence.** A plain read with the holder condition answers 404 before the body is parsed, so a stranger never learns about the body rules; the body (400) is checked before the transaction, so every 409 comes after it.
- **Webhook in the same transaction.** `ticket.transferred` is enqueued with `serializeTransfer` (`{ticket without code, from_email, to_email}`, reading D2) inside the transfer's transaction: it exists if and only if the transfer commits. `from_email` is the stored holder email before the change, `to_email` is the address as sent.
- **What changes.** `holder_email`, `code`, `transfer_count` and `holder_name`. The seat, the order and the money fields stay ("The ticket keeps its `id`, its order, its seat and everything it cost"). `to_email` is stored as sent; matching is always case-insensitive.
- **The name moves with the ticket** (follow-up T1, amended 2026-12-05). "Attendee lists and CSV exports show the current holder", and the old holder's name beside the new holder's email shows neither. The same statement sets `holder_name` to the name of the user whose `email_lower` is `lower(to_email)`, or `''` when no account has that email (the recipient needs no account). It is a subquery in the one `UPDATE`, so the race guarantees above are unchanged. The name is taken at transfer time; a recipient who registers later keeps `''` on this ticket.
- **Responses.** The transfer answers `{ticket}` without `code`: the caller no longer holds it. `GET /api/tickets/{id}` answers the holder with `code`, whatever the ticket's status (a refunded ticket shows `void` to its new holder).

## Alternatives rejected
- `SELECT ... FOR UPDATE`, check in code, then `UPDATE`: correct, but two round trips holding the row lock, and the check logic exists twice (in code and in the refusal re-read).
- Keeping the previous holder's `holder_name` (this record's first reading): the attendee list, its `?q=` search, check-in and the CSV showed one person's name with another's email, and `?q=<old name>` found a ticket that person no longer holds.
- Deriving a name from `to_email` (the local part): invents data nobody gave.
- Letting owners and staff read `GET /api/tickets/{id}`: reading D6 is literally the holder only; owners see tickets through the org routes.

## Consequences
Changing `code` (a unique column) makes the transfer take the strongest row lock on the ticket. The transaction locks nothing before it and only reads (plus the outbox insert) after it, so it cannot deadlock with refunds (ticket rows `FOR NO KEY UPDATE`, then `refund_tickets` inserts) or check-in (one conditional update).

## Held by
`tests/db/transfers/transfers.test.ts` (each race eight times, with the expected end state of the row for either winner; the 409 order; the webhook; the holder name for a registered and an unregistered recipient, read through the attendee list), `tests/unit/transfers/rules.test.ts`.
