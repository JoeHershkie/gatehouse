# 0151. Teams module: every tree, team membership and event team write locks the org row first and re-reads access under the lock

## Status
Accepted, 2026-12-05 13:20. Trigger: twist 1 (Addendum A, teams). Builds on [0005](0005-lead-teams-access-policy.md).

## Context
Addendum A's rules depend on the whole team tree at the moment of a write: no cycles (`team_cycle`), at most 5 levels (`team_too_deep`), a lead may add only users already in their subtree, only an owner may add someone's first team or remove their last, and a team with child teams or events cannot be deleted (`team_not_empty`). Two concurrent moves can each pass these checks alone and together build a cycle or a sixth level. A lead removed from a team a moment ago must not still act on it. Permission was read once, on the pool, before the transaction, so it could be stale by the time the write ran.

## Decision
- **One lock and a second read.** Every write to `teams`, `team_memberships` or an event's `team_id` first takes the org row `FOR NO KEY UPDATE`, then re-reads the caller's access under that lock (`lockedOrgAccess` in `src/shared/access.ts`) and repeats its checks on the fresh read. Every writer of those tables takes the same lock, so the tree cannot change until commit.
- **Check order.** 404 (org, then the path team), the coarse 403, 400 for the body; then, under the lock: body ids (404), body-dependent 403s, `team_cycle` before `team_too_deep` (B8), the 409s, the write.
- **Tree rules are pure functions** in `src/modules/teams/tree.ts` over the org's teams read under the lock. A move rewrites the whole subtree's depth and the parent in one `UPDATE`, because `teams_root_depth` is checked per row. The depth `CHECK` is the backstop.
- **Lead limits live in the shared policy** (`mayAddToTeam`, `mayRemoveFromTeam`, `mayCreateEventInTeam`, `mayMoveEvent` in `src/shared/access.ts`), not in the module, because they read other users' memberships.
- **Event edits stay off the org lock.** Only an event create with a non-null `team_id`, or a `PATCH` that carries `team_id`, takes the org lock; ordinary edits lock only the event row, as in [0150](0150-events-local-time-resolution.md), so they do not queue org-wide on the p95 path. A `PATCH` whose only field is `team_id` is a team move and is allowed on a cancelled event, so a team holding only cancelled events can still be emptied (B7).
- **Lock order** is always the org row, then the event row. Database errors that the lock makes impossible (foreign key, unique and depth violations) are still mapped to the API's 404, 409 or 400, never 500.

## Alternatives rejected
- SERIALIZABLE isolation for tree writes: under contention the retries run out and the answer is 500, and every check still reads the whole tree.
- Locking only the team rows involved: a cycle or depth check depends on teams outside the moved subtree.
- Locking the org row on every event `PATCH`: unrelated edits would serialise org-wide.

## Consequences
Team writes and event team moves in one org run one at a time, which is cheap at the sizes the spec describes; each reads the org's team list twice. Ordinary event edits are unaffected. Revisit if one org holds thousands of teams.

## Held by
`tests/unit/teams/tree.test.ts`, `tests/db/teams/races.test.ts` (concurrent moves, delete against an event moving in, member add against org removal, two leads removing a user's last two teams), `tests/db/teams/routes.test.ts`, `tests/db/events/routes.test.ts`, the constraints in `db/migrations/002_teams.sql`, conformance C-572 to C-683.
