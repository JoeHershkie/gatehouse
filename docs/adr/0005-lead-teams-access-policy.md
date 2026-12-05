# 0005. Teams: one access policy module, a stored team depth, and lead webhook fan-out in the outbox query

## Status
Accepted, 2026-12-05 13:15. Trigger: twist 1 (Addendum A, teams).

## Context
Addendum A makes what a staff member may see depend on a team tree: "A user covers an event if the event has no team, or if its team is in the subtree of any team the user belongs to", and "Events a staff member can't see are 404 for them, not 403, on every route that takes an event or something inside it", with lists, the ledger and CSV exports "filtered by the same rule". A v1 route only asked whether the caller was a member or an owner, so every module would otherwise grow its own team query.

## Decision
- `src/shared/access.ts` builds one `OrgAccess` per request (`orgAccess`): the caller's role, their teams, `covered` (null when they see every event: an owner, or staff in no team) and `led` (the subtrees of the teams they lead). Routes decide only through its functions: `requireVisibleEvent` (404 when unseen), `visibleEventsSql` and `ledEventsSql` (a condition inside the list query, never a filter after it), `requireRefundRight`, `requireOwnerOrLead`, `managesTeam`, `mayCreateEventInTeam`, `mayMoveEvent`.
- Schema `db/migrations/002_teams.sql`: `teams` stores `depth` with `CHECK (depth BETWEEN 1 AND 5)`, so a sixth level cannot be written even by a bug in a move; parents, event teams and team memberships use same-org composite foreign keys, team memberships reference the org membership with `ON DELETE CASCADE` (leaving the org leaves every team; a non-member cannot join), and an event's team is `RESTRICT`, so a team with events cannot be deleted.
- `enqueueWebhookEvent` takes the event id. One `INSERT ... SELECT` picks the webhooks: an owner's webhook (`lead_user_id` null) always, a lead's only when its lead is lead of the event's team or an ancestor at that moment, inside the transaction of the change.

## Alternatives rejected
- A permission check per module against `team_memberships`: the same rule in nine places, and rule 8's lists would drift from the single-event routes.
- Computing depth with a recursive query on every write: correct only if every writer remembers it; the stored depth is held by a constraint.
- Filtering lead webhooks in the delivery worker: the decision would be taken at delivery time, not "when the event fires".

## Consequences
Every org-scoped route makes one extra query for the caller's teams (two when they are in a team). The team list of an org is read whole to compute subtrees, which is cheap at the sizes the spec describes and is the first thing to revisit if an org held thousands of teams. Moving a team must rewrite the depth of its whole subtree in the same transaction.

## Held by
`tests/db/teams-contract.test.ts` (visibility, list and lead filters, lead fan-out decided at fire time, depth, same-org and membership constraints, cascade on leaving the org).
