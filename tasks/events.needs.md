# events lane: requests for the lead

## N1. Over-long path parameter returns Fastify's own body (src/app.ts)
`GET /api/events/<400 x "a">` returns `414 {"error":"Bad Request","code":"FST_ERR_MAX_PARAM_LENGTH",...}`, which breaks the contract's error format ("every non-2xx"). The router raises it before `setErrorHandler`, so it needs Fastify's `frameworkErrors` option (or a larger `maxParamLength` plus a 404) in `src/app.ts`. Reading I would pick: 404 `not_found` (no resource has such an id). Every lane's routes are affected.

## N2. NUL bytes in path ids or query values become 400 in every lane (src/shared/)
Postgres refuses `\u0000` in text parameters (SQLSTATE 22021), and the error handler maps class 22 to 400 `validation_error`. For an id no row can match, the spec answer is 404. `requireMember` in `src/shared/access.ts` hits this for `/api/orgs/%00/...` in every lane. The events lane guards its own params locally (`pathId` in `src/modules/events/routes.ts`); a shared fix would be `pathParams` (src/shared/route.ts) throwing `notFound()` for a value containing `\u0000`, after which the events lane drops its local guard.

## N3. Readings the events lane chose where the spec is silent (for ambiguities.md / DECISIONS.md)
- `description` may be omitted on create (stored as `""`); `title`, `timezone`, `starts_at_local`, `ends_at_local` are required. A literal test author who omits `description` in a fixture still gets 201; one who tests "missing title" still gets 400.
- Local times are `YYYY-MM-DDTHH:mm`; a trailing `:00` seconds is accepted and echoed back without it. Any offset or `Z` is 400 `validation_error` ("no offset").
- `timezone` must be an IANA name (letters first, so `+03:00` style offsets are 400); stored exactly as sent.
- `sales_start` / `sales_end`: ISO 8601 date-times; an offset is converted to UTC, no offset is read as UTC, `null` means omitted (on PATCH, `null` clears it). If both are set, `sales_end <= sales_start` is 400 `validation_error`.
- Strings: `title` and ticket type `name` 1 to 200 characters and not blank; `description` up to 10,000.
- PATCH 400 checks (including a resulting `ends_at <= starts_at` or sales window) run before 409 `event_cancelled` and `quantity_below_sold`, per the contract's precedence.
- Publish ignores any body.

## N4. ADR index (docs/adr/README.md)
Please add `0150-events-local-time-resolution.md` to the events table: "Wall-clock event times resolved by probing the zone's offsets; edits lock the event row".

## N5. 413 on an oversize JSON body sometimes resets the connection (src/app.ts)
Conformance `C-047 C-082 a JSON body over 1 MB is 413 payload_too_large on every JSON body route` fails with `fetch failed: ECONNRESET` / `UND_ERR_SOCKET`. Reproduced on several routes (1 in 3 posts of a 2.2 MB body to `/api/orgs/x/events` with a valid token): Fastify answers 413 from the body parser and closes the socket while the client is still uploading. It is not route-specific; the handler never runs. Likely fix in `src/app.ts`: let the parser drain the rest of the request (or answer 413 from Content-Length before reading and keep the connection open), so the client reads the 413.

## N6. Conformance failures seen from the events worktree that belong to other lanes (for routing)
- `C-557 huge strings are 400 or stored, never 5xx`: check-in with a long `code` returns 400 where the test expects 404 (lane door).
- `C-143 ... staff get 403 forbidden on every owner-only route`: `DELETE /api/orgs/{orgId}/webhooks/{id}` returns 404 to staff (lane webhooks, not yet on main when run).

## N7. Twist 1 plan (docs/plan/PLAN.md is not on this lane's Owns line; lead, please copy it there)
Regenerated after Addendum A. Every new clause is failing until the teams routes exist, because the suite builds its trees through them. Slices are vertical (route, policy call, store, database test), ordered by clauses turned green.

1. **Teams module: tree and membership routes** (`src/modules/teams/`). The seven team routes, depth and cycle checks, subtree depth rewrite on move, delete rules, lead management limits, all under the org row lock. Turns green directly: C-572 to C-586, C-596, C-621 to C-637, C-658 to C-667. It unblocks every clause the suite sets up through teams (all the ones below).
2. **Events on the policy, with `team_id`** (`src/modules/events/`). `orgAccess` and `requireVisibleEvent` on every org event route, the list filter in the query, `team_id` on create and update with the create and move rules. Turns green: C-587 to C-595, C-597 to C-601, C-607 to C-609, C-615, C-618, C-638 to C-647, C-668, C-669.
3. **Other lanes' call sites** (their tasks' "Update (lead, 13:17)"), green once slice 1 is on main: door C-611 to C-614, C-670; orders C-610, C-616, C-619, C-620, C-673, C-675, C-676; money C-602, C-605, C-606, C-617, C-648 to C-650, C-671, C-677 to C-679; webhooks C-604, C-651 to C-657, C-672, C-680 to C-683; identity C-633 (cascade is in the schema), C-674.

## N8. Twist 1: shared policy gaps (ADR 0151 G1, G2) for src/shared/access.ts
- G1: the lead limits of "Managing teams" (target already in a team of the lead's subtree; first team; last team) are not in the policy. The lane holds them in `src/modules/teams/limits.ts` (`mayAddToTeam`, `mayRemoveFromTeam`), built only on `orgAccess` of the target and `subtreeIds`. Request: move them into `src/shared/access.ts`; the lane then deletes its copy.
- G2: every writer of the team tree, team memberships or an event's team needs "lock the org row, then read access again". Identity, teams and events each hold a copy. Request: `lockedOrgAccess(tx, orgId, userId)` in `src/shared/access.ts`.
- G6: ADR 0005 and contract.md say RESTRICT on `events.team_id`; the migration declares no action (same behaviour, not deferrable). Docs only.

## N9. Twist 1 readings the lane chose (for docs/spec/ambiguities.md; ask in the room if score-relevant)
- **Moving a cancelled event off its team.** B7 says only an owner PATCH empties a team, but v1 answers a PATCH on a cancelled event with 409 `event_cancelled`. Chosen: a PATCH whose only field is `team_id` is a move and is allowed on a cancelled event (same move rules). Any other field, or an empty body, on a cancelled event is still 409. A literal test of "PATCH a cancelled event is 409" that sends `title` still passes.
- **"A team of that subtree" for a lead with several lead teams.** Chosen: the subtree of the caller's lead team that contains the target team, so a lead of Music and of Sports cannot pull a Sports member into Music by leading both. A literal author testing one lead team sees no difference.
- **PATCH team with no `name` and no `parent_team_id`** (`{}`) is 400 `validation_error` ("either, or both").
- **Team names** are 1 to 200 characters, whitespace allowed (only the length is stated).

## N10. Twist 2 readings the lane chose (for docs/spec/ambiguities.md)
- `PATCH` of a ticket type with `seats` is 400 on any type, seated or not (seats cannot be changed after the type is created; an unseated type cannot become seated). `seats: null` is also 400. `quantity` on an unseated type is unchanged from v1.
- Ticket type create with `seats: null` or `quantity: null` is 400 (`null` is not "omitted" there).
- A seated create's labels must all be valid and distinct ignoring case before anything is written; a cancelled event is 409 only after those 400 checks.
- `tax_rate_bps` counts as an edit field: a PATCH carrying it on a cancelled event is 409 `event_cancelled` (only a `team_id`-only PATCH may touch a cancelled event, N9).

## N11. ADR index (docs/adr/README.md)
Please add `0152-events-seated-ticket-types.md` to the events table: "Seated ticket types are created whole from their labels and never change shape".

## N12. Follow-ups T1 and T2 (for docs/spec/ambiguities.md, line 138)
- T1: the N9 reading now says a `team_id`-only PATCH on a cancelled event is allowed only when it changes the team. A `team_id` that is the event's current team, or `null` when it already has none, is 409 `event_cancelled` (after 404 for an unknown team and 403 for a caller who may not move it), for owners and staff, and writes nothing. Please change ambiguities.md line 138 from "a PATCH whose only field is `team_id` is a move" to "a PATCH whose only field is a `team_id` that changes the event's team is a move".
- T2: `DELETE .../teams/{teamId}/members/{userId}` now answers 404 for a `userId` not in the team before the 403 for a caller who may not manage the team, as line 120 already says. A body on that DELETE stays 400 after the manage 403 and before the lead's last-team 403.

## N13. Follow-up T3 (for docs/spec/ambiguities.md, line 120)
- `DELETE .../teams/{teamId}/members/{userId}` now checks the lead's last-team limit (403) before the body (400), since the limit does not depend on the body. This replaces the N12 note "A body on that DELETE stays 400 after the manage 403 and before the lead's last-team 403". Please append to line 120: "On that DELETE a body, which it never needs, is checked last: a malformed JSON body is 400 only after every 404 and 403."
