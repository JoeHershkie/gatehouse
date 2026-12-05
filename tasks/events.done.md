# events lane: done

## Twist 1 (Addendum A, teams)
Landed on main: 1eff6db (ADR 0151, plan N7, policy gaps N8, readings N9) and 4c607c0 (the teams module and event `team_id`). This file lands after them.

### Acceptance
- Conformance, against this worktree's stack on main at cb5c244 plus this lane: every twist file (`team-access`, `team-events`, `team-leads`, `team-members`, `team-webhooks`, `teams`, `load/teams`) has 161 of 161 passing and none skipped. The stack and the suite ran with `WEBHOOK_ALLOWED_HOSTS=localhost,host.docker.internal`, so the lead webhook fan-out tests ran.
- The whole suite in one run: 928 passed, 13 failed, 3 skipped. None of the 13 is a twist clause. Re-run on a matching stack, these pass: the four tenancy cross-path snapshots, the two hold-length tests (C-028, C-322) and the two retry-spacing tests (C-519, C-520). Their first run used a stack with a 5 s hold and a 1 s retry base, but the suite was not given those values.
- Still failing: the four latency tests (C-535, C-536) on a Mac shared by several lanes' stacks (order detail, org orders, attendees and order create; lanes orders and door), and C-039, a path id over 300 characters answering 404 before 401 (`src/app.ts`, lead; already in testwriter.needs.md).
- `make verify` passed on the land.
- Database tests: `tests/db/teams/routes.test.ts` (depth 5 and 6 on create and move, cycle on self and on a deep descendant, cycle before depth, delete rules, precedence, lead limits, event `team_id` create and move, moving a cancelled event off its team) and `tests/db/teams/races.test.ts` (concurrent moves building a cycle, two moves passing level 5 only together, a team delete against an event moving into it, adding a team member while they are removed from the org, two leads removing a user's last two teams, a lead removed mid-request). Unit tests: `tests/unit/teams/tree.test.ts`.

### Stubbed locally (for the lead, tasks/events.needs.md N8)
- The lead limits (first team, last team, target in the lead's subtree) live in `src/modules/teams/limits.ts` until `src/shared/access.ts` holds them.
- "Lock the org row, then re-read access" is a local function in teams and in events until a shared `lockedOrgAccess` exists.
- NUL bytes in path ids and body ids are guarded locally (N2).

### Readings (N9, for ambiguities.md)
- A PATCH whose only field is `team_id` may move a cancelled event (B7 needs it so a team holding a cancelled event can be emptied). Any other field on a cancelled event is still 409.
- A lead with several lead teams may add a user only from the subtree of the lead team that contains the target team.
- PATCH team with `{}` is 400.

## v1 (before the twist)
Last code commit before the twist: 891e91c. Unit tests prove the DST gap and overlap for America/Toronto and Europe/London (`tests/unit/events/localtime.test.ts`).
