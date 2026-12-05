# events lane: done

## Follow-up T3 (triage 16:05)
Landed on main: 963c068 (code, database test and needs N13). This file lands after it.
- `DELETE .../teams/{teamId}/members/{userId}` checks the lead's last-team limit (403) before the body (400). Order: caller's org 404, team 404, `userId` in the team 404, manage 403, last-team 403, malformed JSON body 400. Database test: `tests/db/teams/routes.test.ts`, "removing a team member: the lead's last-team 403 comes before the 400 for a malformed JSON body" (failed with 400 before the fix). Checked on the running stack with curl: lead and the target's only team with `{bad` is 403; lead and a made-up user is 404; plain member is 403; owner with `{bad` is 400; owner with no body is 204.
- Conformance on 963c068 (stack with `WEBHOOK_ALLOWED_HOSTS=localhost,host.docker.internal`): the events, ticket type, timezone, fees and tax, seats and team files pass 289 of 289, none skipped. The whole suite: 1290 tests, 6 failed, 20 skipped. None of the six names an events or teams clause: three latency tests (C-535, C-536; a Mac shared by several stacks, p95 505 to 614 ms), C-039 and C-040 on Addendum B routes (the test sends a body on GET; dispute already filed), and C-556 promo injection (disputes in promos.md and orders.md). The skips are expiry, restart and token-lifetime tests that need a stack started with other settings.
- Stubbed: nothing new.

## Follow-ups T1 and T2 (triage 14:25 and 14:30)
Landed on main: 8311ec9 (code and database tests) and 5bb02c9 (needs N12). This file lands after them.
- T1: a `team_id`-only PATCH on a cancelled event is a move only when it changes the team. The event's current team, or `null` when it already has none, is 409 `event_cancelled` for owners and staff, after 404 for an unknown team and 403 for a caller who may not move the event, and nothing is written. A real move by the owner is still 200. Database test: `tests/db/teams/routes.test.ts`, "a team_id-only PATCH on a cancelled event that keeps its team ...".
- T2: on `DELETE .../teams/{teamId}/members/{userId}` the order is now: caller's org (404), team (404), `userId` in that team (404), the right to manage the team (403), body (400), then the lead's last-team 403. Database test: "removing a team member: a userId not in the team is 404 before the 403 ...", for a team member and for staff in no team, each with a made-up id, an org member outside the team and another team's member.
- Checked with curl on this worktree's stack: same team 409, unknown team 404, a real move 200, unchanged `null` 409, staff deleting a made-up member 404. The app log had no 5xx.
- Conformance: the event and team files (`events`, `ticket-types`, `timezones`, `team-events`, `teams`, `team-members`, `team-leads`, `team-access`, `fees-tax`, `seats`): 274 of 274. `tenancy/**` on main at 5bb02c9 (with the new team-position matrix): 238 of 238.
- Whole suite, run once (600 s hold, webhook hosts not allowed): 1,161 tests, 1,088 passed, 4 failed, 69 skipped. None of the failures is an events clause: C-039 and C-040 on the Addendum B routes (the test library sends a body on a GET; testwriter), C-368 and C-679 (money's disputed v1 summary test; it passes on main at 5bb02c9), C-556 C-693 C-694 C-720 (promo codes, promos lane). The skips need `WEBHOOK_ALLOWED_HOSTS` or `ORDER_HOLD_SECONDS<=30`.
- `make verify` passed on the land.

## Twist 2 (Addendum B: fees, tax, seated ticket types)
Landed on main: c5f09df (`tax_rate_bps` on events, `fee_cents` on ticket types, seated ticket types created from labels through `createSeats` in the same transaction, PATCH refusals; unit and database tests) and ffcaf6a (ADR 0152, readings N10, index request N11). This file lands after them.

### Acceptance
- Conformance: every test naming C-744 to C-751, C-769, C-770 or C-782 to C-795 passes (33 of 33) in `fees-tax`, `seats`, `seat-orders` and `security/addendum-b`, run against this worktree's stack on main at c4bfa51 plus this lane. The v1 and twist 1 event files (`events`, `ticket-types`, `timezones`, `team-events`) still pass, 109 of 109.
- Whole suite, run once (stack and suite with a 5 s hold, 1 s retry base, webhook hosts allowed): 38 failing tests, none naming an events clause. By owner:
  - door: CSV export seat column and attendee seat (C-825 to C-827, C-434, C-472), CSV import of seated rows (C-823, C-771).
  - seats, orders and money: C-819 to C-821 (seat sold once across refund and rebuy; overlapping seat requests).
  - promos: C-556 C-693 C-694 C-720 (injection strings as promo codes); orders: C-739 to C-741 (idempotency with a code).
  - testwriter: C-039 and C-040 on the new routes fail inside the test with `TypeError: Request with GET/HEAD method cannot have body` (the lib sends a body on a GET).
  - Load: C-535 to C-547. The seeding step timed out (load average 31 on the shared Mac); no latency was measured. Public list and detail are still one query per page and two queries per event (ADR 0150).
  - The rest (tenancy matrix rows, waitlist, refunds, ledger, fan-out) fail at a fixture `pay` that got 409 "Order is expired": the 5 s hold ran out on the loaded machine before the fixture paid.
- `make verify` passed on both lands.
- Unit tests (`tests/unit/events/schemas.test.ts`): tax and fee ranges, both or neither, label rules, 5,000 and 5,001 labels, duplicates ignoring case, PATCH refusals. Database tests (`tests/db/events/routes.test.ts`): defaults, create and PATCH of `tax_rate_bps` and `fee_cents`, public responses carry them, seat rows written in creation order, nothing written on a 400, cancelled event 409 after the 400 checks, seated PATCH refusals.

### Stubbed
Nothing. `remaining` for a seated type relies on the seats and orders lanes keeping `reserved` and `issued` in step with the seat rows (tasks/seats.md).

### Readings (N10, for ambiguities.md)
- PATCH with `seats` is 400 on every type; `quantity` is 400 only on a seated type.
- `seats: null` or `quantity: null` on create is 400.
- A PATCH carrying `tax_rate_bps` on a cancelled event is 409 `event_cancelled`.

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
