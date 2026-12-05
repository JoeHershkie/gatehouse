# door: done

Landed on main: eb3957f, 7bf4330 (routes and tests), a35420b (ADR 0300), 3f05572 (upload limit), d84a711 (check-in code length), 9c7f3cd (Twist 1, teams), 8b2929d (follow-up T1, NUL bytes).

## Twist 1 (Addendum A, teams): 9c7f3cd
- `staffEvent` in `src/modules/door/scope.ts` now decides through `orgAccess` and `requireVisibleEvent` (src/shared/access.ts). It is the only access check on check-in, attendees, CSV import, CSV export and cover upload.
- `tests/db/door/teams.test.ts` (built with `buildTeam`, `addTeamMember`, `setEventTeam`): staff in a team get 404 on all five routes for an event outside their teams' subtrees, and no ticket is checked in or cover stored. The same staff get 200 on an event in a child team and on an event with no team. Staff in no team and the owner get 200 everywhere. Run against the old `scope.ts`, the first test failed (all 200).
- The running stack (teams rows inserted with psql, because no teams routes exist on main yet) gave 404 on all five routes for an uncovered event, with no cover row written. Covered events gave 200.
- Conformance: `tests/conformance/team-access.test.ts` (C-611 to C-614, C-670; 22933f2) passes against this worktree's stack on dd26578 with the teams module, along with the door files: 111 of 111.

## Follow-up T1: 8b2929d
- A CSV import row with a NUL byte in any cell is reported in `errors` (`a cell contains a NUL character`) with its row number, and the rest is imported. The whole import used to be 400.
- A check-in code containing a NUL byte is 404 `not_found`. It used to be 400.
- Database tests for both failed before the change (400 vs 200/404), plus a unit test in `tests/unit/door/csv.test.ts`. Checked with curl on the running stack.

## Acceptance (this worktree's stack, rebased on 8b2929d)
- Door conformance files (attendees, checkin, covers, csv-export, csv-import, load/checkin): 85 of 85 pass.
- `load/latency.test.ts` run alone: all 9 pass, C-544 (attendee list p95) included. In the full-suite run at concurrency 8 every p95 route failed at once (attendees p95 947 ms) while the Mac's load average was 136. That points to host contention, not a door regression.
- Full suite, other failures, none of them door clauses: C-039/C-052 (overlong ids without a token are 404, expected 401; identity's C-039 request to the lead) and C-337/C-054 (orders idempotency).
- `make verify` green through `scripts/land.sh` for both lands.

Stubbed: nothing.
