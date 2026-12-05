# door: done

Landed on main: 992dc27 and 651daa0 (Twist 2), eb3957f, 7bf4330 (routes and tests), a35420b (ADR 0300), 3f05572 (upload limit), d84a711 (check-in code length), 9c7f3cd (Twist 1, teams), 8b2929d (follow-up T1, NUL bytes), 957eb48 (follow-up T3, upload-limit test).

## Follow-up T3 (gates.needs 7, flaky upload-limit test): 957eb48
- `tests/db/door/upload-limits.test.ts` tags each upload with an id header and watches the raw server's replies. For each upload it asserts that the server answered 413 (no 5xx, nothing unanswered). Every reply the client completed must be the `payload_too_large` body. A client network error counts as its own outcome only when the server sent its 413 before it had read the whole request body: the reset-while-sending race. Any other client error fails. At least 90% of the uploads must read the 413 body.
- No app change. The drain was already in place (`drainingOnError` in `upload.ts` and the 413 branch of the error handler in `src/app.ts`).
- Old test: 20 of 20 passed at load average around 50, so the reset did not reproduce. New test: 20 of 20 passed at load averages 50 to 70 before landing.
- Mutation checks, reverted before commit: a 500 from `readUpload` fails on "the server answered 500". Replying 413 before reading the body, with draining off and `Connection: close`, fails on "only 45 of 60 uploads read the 413 body; 15 were reset while sending". The test still catches a dropped drain and a non-413 reply.
- Conformance on this worktree's stack at 957eb48: the door files (attendees, checkin, covers, csv-export, csv-import, load/checkin) give 91 of 91. The full suite gives 1287 of 1290. The 3 failures are not door clauses and are the known test-client errors: C-039/C-040 (GET with a body) and C-556/C-693 (`every` of undefined).

## Twist 2 (Addendum B): 992dc27 (structural), 651daa0 (behaviour)
- Attendee list items select every ticket column the serializer reads: `seat`, `price_paid_cents`, `fee_cents`, `tax_cents`, `refunded_cents`, `transfer_count` (C-826). Check-in already returned every column (C-825).
- CSV export columns are `ticket_id, email, name, ticket_type, seat, status, checked_in_at`, with `seat` empty when unseated (C-827). Export rows are now keyed by column name (`ExportRecord`), so a value cannot land under the wrong header.
- CSV import reports a row for a seated ticket type in `errors` ("ticket_type is a seated ticket type, which cannot be imported") and imports the other rows (C-823). Comp tickets keep price, fee, tax and `refunded_cents` 0 from the column defaults (C-771).
- Current holder in the list and export (C-859, C-860) and the 404 for a replaced code (C-848) needed no code change. `tests/db/door/seats.test.ts` covers them. Before the change, 4 of its 6 tests failed: the list fields were missing, the export had the v1 header, and the seated row was imported.
- Running stack (curl via a throwaway script, seated type made with psql because seated creation was not on main yet): import mixed/seated-only, check-in 200 then 409, unknown code 404, bad body 400, the attendee fields, the CSV header and seat cell, the old code 404, no auth 401. The app log had no errors.
- Conformance on this worktree's stack, rebased on 4cd18dc: the door, seat-orders, transfers, transfer-visibility, fees-tax, money-refunds and load check-in/transfer files gave 180 of 180. The full suite gave 1157 of 1161. The 4 failures are not door clauses: C-039/C-040 (the test client sends a body on GET, a TypeError in the test), C-556/C-693 (promo injection test, TypeError reading `every`), and C-368/C-679 (the tenancy ledger test expects the v1 three-key summary, the same as the money lane's C-396/C-778 dispute).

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
