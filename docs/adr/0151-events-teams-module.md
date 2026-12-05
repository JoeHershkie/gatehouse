# 0151. Teams module: every tree, team membership and event team write locks the org row first and re-reads access under the lock

## Status
Accepted, 2026-12-05 13:20. Trigger: twist 1 (Addendum A, teams).

## Context
Addendum A adds seven team routes and an event `team_id`. Its rules depend on the whole tree at the moment of the write: "Setting a parent that is the team itself or one of its descendants returns 400 `team_cycle`", "Creating or moving a team so that any team would be deeper returns 400 `team_too_deep`", "a lead can only add users who are already in a team of that subtree. Only an org owner can add a user to their first team, or remove a user from their last team", and "Deleting a team with child teams or events returns 409 `team_not_empty`". Two concurrent moves can each pass a check alone and together build a cycle or a sixth level. A lead removed from a team a moment ago must not still act. The lead's contract (ADR 0005) gives one policy module, `src/shared/access.ts`, with a stored `depth` checked 1 to 5, same-org foreign keys, and team changes serialised on the org row. This record says how the events lane builds on it and where it falls short.

## Decision
Modules touched by this lane:
- New `src/modules/teams/`, found by `loadModules` through `index.ts` exporting `module`. `routes.ts` holds the seven routes. `tree.ts` holds the depth and cycle rules as pure functions over `orgTeams`. `store.ts` holds the SQL. The lead limits (`mayAddToTeam`, `mayRemoveFromTeam`) and `lockedOrgAccess` now live in `src/shared/access.ts` (moved in eab2365); this module first held the lead limits (see the gaps below).
- `src/modules/events/`: `team_id` on create and PATCH. The routes move off `requireMember` and onto `orgAccess`, `requireVisibleEvent` and `visibleEventsSql`, the last one inside the org list query. `team_id` is added to `EVENT_COLUMNS` in `store.ts`. It is missing today, so `serializeEvent` always returns null for it.

Request shape for every write that changes the tree, team memberships or an event's team:
1. Before the transaction, using the pool, in the order set by ambiguities.md "Precedence on team routes": `orgAccess` (404); the path team in this org (404); the coarse 403 (`requireOrgOwner` for PATCH and DELETE of a team; `managesTeam(path team)` for both member routes; for POST teams, the caller must be an owner or `isLead`, because nothing else could succeed); then `parse()` (400).
2. Inside `withTx`, the first statement is `SELECT id FROM orgs WHERE id = $1 FOR NO KEY UPDATE`. The next is `orgAccess(tx, ...)`, read again, and the path checks run again on that fresh read. The access read in step 1 happens before the lock, so it can be stale. Without the second read, a lead who was just removed from a team, or whose subtree was just moved, would still act. Every writer of `teams` and `team_memberships` takes this lock, and identity's member removal already does (`changeMembership`). So the second read sees a tree that cannot change until commit.
3. Then the body ids (404: `parent_team_id` not a team of this org; `user_id` not an org member), the body-dependent 403s, `team_cycle`, then `team_too_deep`, then the 409s, then the write.

Tree rules (`tree.ts`), applied to `orgTeams(tx)` read under the lock:
- Create: depth is `parent.depth + 1`, or 1 for a root. Above `TEAM_MAX_DEPTH` the answer is `team_too_deep`.
- Move: if the new parent is in `subtreeIds(all, [teamId])`, which includes the team itself, the answer is `team_cycle`. This is checked first (B8). Otherwise `delta = newDepth - team.depth`, and if the deepest team in the subtree plus `delta` is above 5, the answer is `team_too_deep`. One statement rewrites the subtree: `UPDATE teams SET depth = depth + $delta, parent_team_id = CASE WHEN id = $team THEN $parent ELSE parent_team_id END WHERE org_id = $org AND id = ANY($subtree)`. It has to be one statement. `teams_root_depth` is checked on each row as it is written, so setting the parent and then the depth in two statements fails when a root is moved down. The depth CHECK is the backstop.
- Delete: under the lock, `EXISTS` on child teams, or on events with that team in any status (B7), gives 409 `team_not_empty`. Otherwise the team is deleted, and its memberships go with it by cascade.

Event `team_id` (`src/modules/events/`):
- Create with `team_id` absent or null keeps today's path, with no org lock. Create with a non-null `team_id` runs, in one transaction: the org row lock, `orgAccess(tx)`, the team in this org (404), `mayCreateEventInTeam` (403, B2), then the insert.
- A PATCH whose body has the `team_id` key takes locks in this order: the org row `FOR NO KEY UPDATE`, then `orgAccess(tx)`, then `requireVisibleEvent(tx, access, id, "FOR NO KEY UPDATE")` (404). Then come the time and body 400s, the new team in this org (404), `mayMoveEvent` only when the value differs from the current one (B4, 403), 409 `event_cancelled`, and the update. A PATCH without `team_id` takes only the event row lock, as in ADR 0150, and re-checks `seesEvent` on the locked row. Ordinary edits therefore never queue on the org row, which is on the p95 path.
- The lock order everywhere is the org row, then the event row. Nothing takes them in the other order. Cancel (lane money) locks only the event row. The key-share lock its inserts take on the org row does not conflict with `FOR NO KEY UPDATE`. A team delete never locks event rows. Its foreign key check takes a key-share lock on referencing events, which does not conflict with an event's `FOR NO KEY UPDATE`. So no lock cycle exists.

Database errors become API errors, mapped in this lane, never 500. These cases cannot happen under the lock, so the mapping only stops a missed path from leaking a 500:
- 23503 (foreign key violation) on `teams_parent_same_org` or `events_team_same_org` during a team delete: 409 `team_not_empty`.
- 23503 on `events_team_same_org` during an event insert or update: 404.
- 23503 on `teams_parent_same_org` during a team create or move: 404.
- 23503 on `team_memberships_team` or `team_memberships_org_member` during a member insert: 404.
- 23505 (unique violation) on `team_memberships_pkey`: 409 `already_member`.
- 23514 (CHECK violation) on the depth CHECK: 400 `team_too_deep`.
- An id in a body that contains NUL is 404 before any query (events.needs.md N2).

## Gaps found in the boundary
- G1. `access.ts` has no lead add or remove limits. Deciding them means reading another user's `team_memberships`, which is a permission read, so they belong in `src/shared/access.ts` (lead-owned), for example `mayAddTeamMember(a, target, teamId, teams)` and `mayRemoveTeamMember(a, target, teamId)`. Until then, `src/shared/access.ts` (`mayAddToTeam`, `mayRemoveFromTeam`; first held in a teams-module file, moved by the lead in eab2365) builds them only on exported primitives:
  - `orgAccess(tx, orgId, targetUserId)` gives the target's teams, and its 404 is exactly the body-id 404 for a user who is not a member.
  - Add, for a caller who is not an owner: the target must already be in some team in the subtrees (`subtreeIds`) of those caller lead teams whose subtree contains the path team. Otherwise 403. A target in no team is the "first team" 403. `already_member` is checked after that.
  - Remove: a target not in the team is 404. Then, for a caller who is not an owner, a target with exactly one team in the org is 403, the caller included.
  
  This was filed in `tasks/events.needs.md` and is resolved: the lead landed the shared functions in eab2365 and removed the module's copy.
- G2. There is no access read under the lock. The org row lock statement and the second `orgAccess` read are copied by each writer: identity has its own copy, and teams and events each get one. One shared `lockedOrgAccess(tx, orgId, userId)` in `access.ts` would make the stale read impossible. Until then, the lane keeps a local function built on `orgAccess`.
- G3. `orgAccess` reads `team_memberships` and `teams` in two statements. On the pool, the two reads can fall on either side of a concurrent move. Read routes accept this ("access is decided per request from committed rows"). Writes avoid it with the second read under the lock.
- G4. Spec gap, for the lead to add to ambiguities.md: B7 decides that "only moving the events off (owner PATCH) empties the team", but v1 answers any PATCH on a cancelled event with 409 `event_cancelled`, which would leave a team holding a cancelled event undeletable. Decision: a PATCH whose only field is `team_id` is a team move, not an edit, and is allowed on a cancelled event (with the same move rules). Any other field on a cancelled event is still 409 `event_cancelled`, so the v1 clause holds for every edit it describes.
- G5. "A team of that subtree" is read as the subtree of the caller's lead team that contains the path team, not any team the caller leads. This also goes to the lead for ambiguities.md.
- G6. ADR 0005 and the contract say RESTRICT on `events.team_id`. The migration declares no action, so the default NO ACTION applies. The constraint is not deferrable, so the behaviour is the same here. This is noted so nobody changes the constraint believing it is a fix.

## Alternatives rejected
- SERIALIZABLE isolation for tree writes: under contention `withTx` gives up after five retries and returns 500, and every check would still need to read the whole tree.
- Locking only the team rows involved: a cycle or depth check depends on teams outside the moved subtree, which a concurrent move can change.
- Locking the org row on every event PATCH: unrelated edits would serialise org-wide on the p95 path.
- Relying on the foreign keys alone for a delete racing a move: the data stays consistent, but the permission and tree checks would run against a tree that is still changing.

## Consequences
For one org, team writes and event team moves run one at a time. That is cheap at the sizes the spec describes. Each such write reads the org's team list twice. Ordinary event edits are unaffected. When the lead adds G1 and G2 to `access.ts`, the lane-local copies go. Revisit if one org holds thousands of teams (ADR 0005).

## Held by
`tests/unit/teams/tree.test.ts` (depth 5 and 6 on create and move, cycle on self and deep descendant, cycle before depth), `tests/db/teams/races.test.ts` (concurrent moves: exactly one wins; delete against an event moving in; adding a team member while the org removes them; two leads removing a user's last two teams), `tests/db/teams/routes.test.ts`, `tests/db/events/routes.test.ts` (`team_id`), the CHECK and foreign keys in `db/migrations/002_teams.sql`, conformance C-572 to C-683.
