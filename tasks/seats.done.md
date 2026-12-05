# Seats: done (Twist 2, Addendum B section 3)

Landed on main: 6db2b21 (public seat map), c4b2f7a (seam hardening), 3834b6f (ADR 0650), 3e26b5f (label unit test).

## Acceptance
- Conformance, run against this worktree's stack on main after door's twist 2 land (651daa0): `seats.test.ts`, `seat-orders.test.ts`, `expiry/seats.test.ts`, `load/seats.test.ts`: 48 passed, 0 failed. Every test naming C-782 to C-821 passes.
- Database test: 20 concurrent `holdSeats` calls over overlapping labels, 5 rounds with the ticket type lock and 5 without; each seat goes to at most one order, every loser gets `seat_unavailable`, with no deadlock and no other error (`tests/db/seats/hold.test.ts`).
- `gates/load/race-seats.js` (k6, 10 rounds of overlapping orders, pays, refunds and cancels) passed against the stack: every check succeeded.
- `make verify` green on each land.

## Full suite (once, 1161 tests, 13 failed, none on a seat clause)
- C-535 to C-547 load file: seeding timed out on the shared Mac (about 20 stacks running).
- C-039/C-040 (C-687, C-689, C-692, C-829, C-831) in `security/addendum-b.test.ts`: the test client throws "Request with GET/HEAD method cannot have body" before any request reaches the app. The seat map is public and is not in that list.
- C-556 C-693 C-694 C-720 (promo injection): `TypeError ... reading 'every'` in the test, promo lane.
- C-368 C-679 tenancy ledger summary: the test expects the v2 summary keys, but C-778 adds `fees_cents` and `tax_cents`. That is a stale test for the testwriter.

## Changes to the lead's seam bodies (signatures unchanged)
- `holdNextSeat` no longer uses `SKIP LOCKED`: a seat locked by a hold that then rolls back was skipped, and the promoted order could end up with no seat.
- `releaseTicketSeats` frees a seat only while it still belongs to the ticket's order, so a repeated call cannot free a seat someone bought later.
- Both release paths lock seats in `(ticket_type_id, lower(label))` order, the same order as `holdSeats`.

## Stubs
None. Open request in `tasks/seats.needs.md`: the ADR index row for 0650.
