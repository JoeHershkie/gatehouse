# 0002. Inventory as locked counters on the ticket type row, backed by a CHECK constraint

## Status
Accepted, 2026-12-05 11:30. Trigger: initial spec.

## Context
"Overselling a ticket type even once is the most expensive bug in the scoring." Holds, payments, expiry, refunds, imports and waitlist promotion all move the same inventory.

## Decision
`ticket_types` carries `reserved` (units held by pending orders) and `issued` (tickets not void). Every change locks the row with `SELECT ... FOR NO KEY UPDATE` (rows of several types in id order), and `CHECK (reserved >= 0 AND issued >= 0 AND reserved + issued <= quantity)` makes an oversell impossible even if a code path forgets the lock: the second writer fails instead.

## Alternatives rejected
- Counting tickets and holds on each request: correct only at SERIALIZABLE, with retries, and slower on the p95 path.
- `FOR UPDATE`: conflicts with the key-share locks that inserting child rows (order items, tickets) takes, and deadlocks under load.

## Consequences
`remaining` is one subtraction on the row. Every path that frees units must decrement a counter and then call `releaseUnits` (waitlist first).

## Held by
`db/migrations/001_schema.sql` (`ticket_types_no_oversell`), `tests/db/schema.test.ts`, the oversell race in `gates/load/`.
