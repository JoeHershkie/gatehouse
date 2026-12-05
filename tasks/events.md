# Lane: events

- Goal: events and ticket types, including DST-correct local times, publish rules and the public event routes, as SPEC.md "API: events and ticket types" states (all but cancel).
- Owns: `src/modules/events/` `tests/unit/events/` `tests/db/events/` `src/modules/teams/` `tests/unit/teams/` `tests/db/teams/`
- Reads: docs/spec/SPEC.md (API: events and ticket types; Domain model and roles), docs/spec/contract.md, src/shared/ (access.ts, serialize.ts event/ticket_type, pagination.ts, validate.ts), db/migrations/001_schema.sql (events, ticket_types).
- Acceptance: every conformance test naming a clause in "API: events and ticket types" passes except the cancel clauses (lane money), plus the event permission cells; `make verify` green. Unit tests prove the DST gap (400 `invalid_local_time`) and overlap (earlier occurrence) for at least America/Toronto and Europe/London.
- Out of scope: `POST .../cancel` and its cascade (lane money); orders; covers (lane door), though `cover_url` comes from the shared serializer.
- Notes:
  - Routes: org event CRUD, publish, ticket type create/patch, `GET /api/events` (published only, `?org={slug}`, unknown slug empty) and `GET /api/events/{eventId}` (published only, else 404). Public routes use `auth: "public"`; they are already in PUBLIC_ROUTES.
  - Local times are `YYYY-MM-DDTHH:mm` wall-clock with no offset; store both local and UTC. A PATCH that changes timezone or either local time recomputes UTC and re-checks `ends_at > starts_at`.
  - `remaining = quantity - reserved - issued`, always from the row. Lowering `quantity` locks the ticket type row (`FOR NO KEY UPDATE`) and refuses with 409 `quantity_below_sold` when it would go below `reserved + issued`; never touch `reserved` or `issued` here.
  - Cancelled events refuse edits, publish and ticket type changes with 409 `event_cancelled` (after 404, 403 and 400 checks).
  - The public list and detail are on the p95 path with 100 events: one query per page, no N+1 for ticket types.
- ADR: 0150-0199

## Twist 1 (Addendum A, teams): this lane is the twist builder (tasks/twist.md)
- The Owns line now includes `src/modules/teams/` `tests/unit/teams/` `tests/db/teams/` (a new module, auto-discovered from `src/modules/teams/index.ts` exporting `module`).
- Build every team route in docs/spec/contract.md "Twist 1" and `team_id` on event create and update. Who may do what comes only from `src/shared/access.ts` (the lead's contract land); never query `memberships` or `team_memberships` for a permission in a route. Schema: `db/migrations/002_teams.sql` (lead).
- Notes: precedence 401, 404, 403, 400, 409 with path resources and the role checked before `parse()` (ambiguities.md "Precedence on team routes" for the body-dependent checks). Team tree changes, team membership changes and event team moves lock the org row (`FOR NO KEY UPDATE`, never `FOR UPDATE`: other rows reference it). Depth is checked for the whole moved subtree; `team_cycle` wins over `team_too_deep`. Deleting a team with child teams or events (any status) is 409 `team_not_empty`; the foreign keys back this up, so map their violation to 409, never 500.
- Acceptance: every clause in tasks/twist.md "Clauses to turn green" passes, "must stay green" still passes, database tests for the depth and cycle races, `make verify` green. A failing twist clause whose cause is outside your Owns line goes to `tasks/events.needs.md` with the clause id and the request and response.

## Twist 2 (Addendum B): fees, tax and seated ticket types
Start after the lead's contract land ("Contract: Addendum B" on main). Contract: docs/spec/contract.md "Twist 2". Same Owns.
- Lead edits in your code (contract land): `store.ts` `EVENT_COLUMNS` gains `tax_rate_bps`, `TICKET_TYPE_COLUMNS` gains `fee_cents, seated`, so responses already carry them at their defaults; `tests/db/events/routes.test.ts` line 106 expects `tax_rate_bps` in the event keys.
- Event create and `PATCH`: `tax_rate_bps` integer 0 to 2,500, default 0 (C-748 to C-751); the serializer already returns it.
- Ticket type create and `PATCH`: `fee_cents` integer 0 to 100,000,000, default 0 (C-744 to C-747).
- Seated ticket types (C-782 to C-795): create with `seats` (1 to 5,000 labels, `^[A-Za-z0-9-]{1,10}$`, unique ignoring case, else 400) instead of `quantity`; both or neither 400; `quantity` = number of seats, `seated` = true; insert the seat rows with `createSeats` (`src/modules/seats/hold.ts`) in the same transaction. `PATCH` with `seats` or `quantity` on a seated type is 400.
- Public ticket type and event responses carry `fee_cents`, `seated` and `tax_rate_bps` through the serializers (C-769, C-770). Changing price, fee or tax never touches existing orders (prices are stored per order item).

## Follow-up T1 (triage, 14:25; Gemini audit 14:15 item 3): a cancelled event accepts only a real move
- ambiguities.md reads a `team_id`-only PATCH on a cancelled event as a move. Today `routes.ts` skips `refuseCancelled` for any `team_id`-only body, so a PATCH that leaves `team_id` as it is (the same team, or `null` when it is already `null`) answers 200 and bumps `updated_at` on a cancelled event, for staff as well. That is an edit, not a move: answer it 409 `event_cancelled` (after 404, 403 and 400, as every cancelled-event edit). A `team_id` that changes stays allowed under the move rules. Database test for the unchanged team, the unchanged `null`, and a real move by the owner.

## Follow-up T2 (triage, 14:30; Gemini audit 14:15 item 1, lead agreed): team member DELETE looks the target up before the manage right
- ambiguities.md "Precedence on team routes" now reads: on `DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}`, a `userId` that is not in the team is 404 before the 403 for a caller who may not manage that team (C-052: a missing path sub-resource is 404 first). Today `removeMember` checks `managesTeam` first, so a team member or staff in no team naming a made-up or non-member `userId` gets 403. Order: caller's org (404), team in this org (404), `userId` in that team (404), the right to manage it (403), then the lead's last-team 403. Database test for a team member and for staff in no team, each with a made-up id and with an org member outside the team.

## Follow-up T3 (triage, 16:05; Gemini audit 15:57 item 4c; low): the last-team 403 before the body 400 on team member DELETE
- `removeMember` runs `noBody(req.body)` before `mayRemoveFromTeam`, so a lead removing a user from their last team with a malformed JSON body gets 400 where SPEC line 67 gives the 403 first. The last-team limit does not depend on the body, so move `noBody` after `mayRemoveFromTeam`. The 404s and the manage 403 stay first. Database test: a lead, the target's only team, a bad JSON body, 403.
