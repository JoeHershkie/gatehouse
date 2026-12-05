# Decision log

One record per decision that a reviewer would otherwise have to guess at. Written at the moment the decision is made, by the session that made it.

One table per lane, kept by the lead. Lead records use 0001-0099; each lane uses the range on the `ADR:` line of its task file.

## lead

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0001](0001-lead-stack.md) | TypeScript on Node 24, Fastify 5, Postgres 18, plain SQL | initial spec | `tests/db/schema.test.ts` |
| [0002](0002-lead-inventory-counters.md) | Inventory as locked counters with a CHECK constraint | initial spec | `ticket_types_no_oversell` |
| [0003](0003-lead-default-deny-and-precedence.md) | Default-deny routing, validation after access checks | initial spec | `tests/db/app.test.ts` |

## identity

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0100](0100-identity-passwords-and-lockout.md) | scrypt passwords and a database-held login lockout with reserved attempts | initial spec | `tests/db/identity/auth.test.ts` |
| [0101](0101-identity-last-owner.md) | Last-owner rule: authorise on arrival, decide under a lock on the org row | initial spec | `tests/db/identity/orgs.test.ts` |

## events

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0150](0150-events-local-time-resolution.md) | Wall-clock event times resolved by probing the zone's offsets; edits lock the event row | initial spec | `tests/unit/events/localtime.test.ts` |

## door

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0300](0300-door-checkin-csv-covers.md) | Check-in as one conditional update; CSV import all-or-nothing on stock; covers sniffed and stored in Postgres | initial spec | `tests/db/door/door.test.ts` |
