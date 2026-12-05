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
