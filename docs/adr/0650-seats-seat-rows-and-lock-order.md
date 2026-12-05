# 0650. Seats: seat rows decide which seat, one lock order for every seat writer

## Status
Accepted, 2026-12-05. Trigger: Addendum B (spec v3), section 3 "Reserved seats".

## Context
"A seat is never held or sold twice. When orders asking for overlapping seats arrive at the same moment, each seat goes to at most one of them, and every request gets a normal response, never a 500 or a timeout." Order creation, payment, expiry, cancel, refunds, event cancel and the waitlist all move seats, from four lanes.

## Decision
- **One row per seat** (`seats`, `003_addendum_b.sql`), with `status` and `order_id`; `seats_taken_by_order` makes `order_id` set exactly when the seat is not `available`. The `reserved` and `issued` counters on the ticket type still decide how many (ADR 0002); the seat rows decide which. `tickets_one_live_seat` is the backstop: two live tickets can never share a seat.
- **Every write goes through `src/modules/seats/hold.ts`.** `holdSeats` locks the requested available rows `FOR NO KEY UPDATE` in `lower(label)` order and updates them in the same statement; fewer rows than labels throws 409 `seat_unavailable`, so the caller's transaction rolls back and nothing is held.
- **Lock order.** Callers lock the ticket type row first (contract lock order), then seats. Seat locks are always taken in `(ticket_type_id, lower(label))` order, by holds and both release paths, so two seat writers never wait on each other in a cycle even without the type lock.
- **The waitlist waits, it does not skip.** `holdNextSeat` locks the first available seat without `SKIP LOCKED`: a seat locked by a hold that then rolls back is still offered, instead of the promoted order getting no seat.
- **Releases are guarded.** `releaseTicketSeats` frees a seat only while it belongs to the ticket's order, so a repeated or late call never frees a seat somebody bought after the refund.
- **Seat map.** `GET /api/events/{eventId}/ticket-types/{ttId}/seats` pages by seat id (insertion order is creation order); 404 for an unseated type, an unpublished event or a type of another event (ambiguity D3), before the page query is parsed.

## Alternatives rejected
- Seats as a `text[]` on the ticket type: every hold rewrites one hot row and two holds of different seats serialize.
- `SKIP LOCKED` for waitlist promotion: faster, but it can hand the promoted order no seat while one is free.
- SERIALIZABLE with retries: the conditional update already gives "at most once"; retries could still fail a request.

## Consequences
A caller that holds seats must not lock seats of another type out of `(ticket_type_id, lower(label))` order. Postgres would detect such a deadlock and `withTx` would retry it.

## Held by
`tests/db/seats/hold.test.ts` (20 concurrent holds over overlapping labels, with and without the type lock; 20 requests for one contested pair; rollback while the waitlist waits; guarded release), `tests/db/seats/map.test.ts`.
