# 0101. Last-owner rule: authorise on arrival, decide under a lock on the org row

## Status
Accepted, 2026-12-05 13:00. Trigger: initial spec.

## Context
"Removing or demoting the last owner returns 409 `last_owner`, also when two owners demote each other at the same moment." Precedence is 401, 404, 403, 400, then 409.

## Decision
`PATCH` and `DELETE` on a member check, without locks, that the caller is a member (404), that the target is a member (404) and that the caller is an owner (403), then validate the body (400). The change itself runs in one transaction that takes `SELECT ... FROM orgs WHERE id = $1 FOR NO KEY UPDATE`, re-reads the target, counts owners and refuses with 409 `last_owner` if it would leave none, then re-checks that the caller is still an owner (403) and applies the change. Two owners demoting or removing each other at once therefore end with one success and one 409 `last_owner`, never zero owners.

## Alternatives rejected
- Re-check the caller's role first under the lock: the loser of the race is by then staff and gets 403, which the spec's example says is 409.
- `FOR UPDATE` on the org row: blocks the key-share locks that inserts of child rows (events, memberships) take, and deadlocks under load.
- Locking owner membership rows only: also correct, but the org row is one stable lock point that adding members cannot sidestep.

## Consequences
Member changes in one org are serialised; other org activity is not blocked.

## Held by
`tests/db/identity/orgs.test.ts` ("two owners demoting or removing each other at the same moment leave exactly one owner").
