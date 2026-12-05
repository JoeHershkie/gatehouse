# 0101. Last-owner rule: authorise on the role held at arrival, decide under a lock on the org row

## Status
Accepted, 2026-12-05 13:00. Trigger: initial spec. Amended 2026-12-05 (follow-up T1, a flaky race test): "on arrival" now means the role the caller held when the request was received, not when its first query ran.

## Context
"Removing or demoting the last owner returns 409 `last_owner`, also when two owners demote each other at the same moment." Precedence is 401, 404, 403, 400, then 409, and a staff member who demotes or removes the only owner gets 403 (C-175, C-177).

The first version read the caller's role with a query that runs a few round trips after the request arrives. When owner A's demotion of B committed inside that gap, B's request (sent at the same moment) read B as staff and got 403, or 404 after a removal, where the spec says 409. The outcome depended on scheduling: the database race test failed at random in land gates, and the conformance test for C-207, which accepts only 409 for the losing demotion, could fail the same way. The rows alone cannot tell "B was demoted a millisecond ago by a concurrent request" from "B has always been staff".

## Decision
`PATCH` and `DELETE` on a member check, without locks, that the caller is a member (404), that the target is a member (404) and that the caller is an owner (403), then validate the body (400). The caller's role for these checks is the one held when the request arrived (see below).

The change itself runs in one transaction that takes `SELECT ... FROM orgs WHERE id = $1 FOR NO KEY UPDATE`, re-reads the target, counts owners and refuses with 409 `last_owner` if it would leave none, then re-checks that the caller is an owner now (403, or 404 if no longer a member) and only then writes. Two owners demoting or removing each other at once therefore end with one success and one 409 `last_owner`, never zero owners.

Role at arrival: the member routes keep an in-process journal of when a user lost the owner role in an org. The entry is set to "pending" inside the transaction before it commits, stamped with the time `COMMIT` returned, and restored to its prior value if the transaction rolls back or retries. Each request takes its arrival time from the framework (when it was received, before authentication). A caller who is not an owner now but held the role at arrival is authorised as an owner for the checks above. That borrowed role only decides which refusal comes first: the locked re-check means a former owner can never change membership. A request that arrives after the other change committed is judged on the role held then: 403 for a demoted caller, 404 for a removed one. Entries older than 60 seconds are pruned on each write.

## Alternatives rejected
- Re-check the caller's role first under the lock, or take the lock before authorising: the loser of the race is by then staff and gets 403, which the spec's example says is 409.
- Let the race test accept 403 or 404 for the late request: the conformance suite (C-207) and the spec sentence both want 409; the app would stay flaky against them.
- Check the last-owner rule before the role for every caller: a staff member demoting the only owner would get 409 instead of 403 (C-175).
- Record the loss in a database column or table: survives several app processes, but needs a schema change in a lead-owned migration for an outcome that only selects an error code. The app runs as one process (compose has one `app` service); if it is ever scaled out, a request served by another process falls back to 403 or 404 and the one-owner invariant still holds.
- A `REPEATABLE READ` snapshot started early: the snapshot is taken at the first query, not at arrival, so the gap stays.
- `FOR UPDATE` on the org row: blocks the key-share locks that inserts of child rows (events, memberships) take, and deadlocks under load.
- Locking owner membership rows only: also correct, but the org row is one stable lock point that adding members cannot sidestep.

## Consequences
Member changes in one org are serialised; other org activity is not blocked. The outcome of two owners demoting or removing each other no longer depends on query scheduling, as long as both requests arrived before either committed. The journal lives in memory and is lost on restart, which only matters for requests in flight across a restart.

## Held by
- `tests/db/identity/owner-race.test.ts`: a wrapped pool holds the losing request's role read until the winning change has committed (409 for demotion and removal; 403 and no change when other owners remain; 403 and 404 for requests that arrive after the commit).
- `tests/db/identity/orgs.test.ts` ("two owners demoting or removing each other at the same moment leave exactly one owner"), 30 rounds per run.
- `tests/unit/identity/ownership-losses.test.ts`.
