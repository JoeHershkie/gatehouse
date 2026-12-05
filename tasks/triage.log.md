# Triage log

The triage thread reads every `tasks/*.needs.md` (on main and in lane worktrees) and every finding in `docs/audit/`, and records each answer here, so lanes never get a conflict in their own needs file. Each answer is one of: done by triage (what changed), task (the task file and section it went to), lead (a contract file only the lead changes, listed under Lead actions), taken by docs (a DECISIONS line the docs thread harvests), info (nothing to change), or refused (reason).

## Lead actions

Highest first. Tick the box and add the commit when done.

- [ ] Launch the identity lane again for **identity.md Follow-up T1** now: its last-owner race test is timing-dependent and fails `make verify` at random (seen in a land gate at 11:50), which blocks every lane's land.
- [ ] Launch the gates lane again for **gates.md Follow-up T1** once its current run ends: conformance a second time under the graders' variables. Without it every webhook delivery, expiry and waitlist promotion test skips in the gate.
- [ ] Launch a new lane **logsafety** (`tasks/logsafety.md`, ADR 0500-0509): a db test that no password, token, card number or webhook secret reaches the logs. Docs cites it in SECURITY.md.
- [ ] **events.needs N1** (`src/app.ts`): Fastify's own 414 body for an over-long path parameter (`FST_ERR_MAX_PARAM_LENGTH`) breaks the error format on every route, and the fuzz pass will find it. Suggested: `frameworkErrors` (or a larger `maxParamLength`) answering 404 `not_found`.
- [ ] **events.needs N2** (`src/shared/route.ts`, `src/shared/access.ts`): a NUL byte in a path id is 400 in every lane (Postgres 22021). Suggested: `pathParams` throws `notFound()` for a value containing `\u0000`; then tell the events lane to drop its local `pathId` guard.
- [ ] **identity.needs 2** (`docker-compose.yml`): `UV_THREADPOOL_SIZE: "16"` in the app service environment. scrypt logins queue behind 4 libuv threads (shared with webhook DNS) under the 50-client p95 load.
- [ ] Readings to append to `docs/spec/ambiguities.md` as decided (none needs a room question):
  - C-431 `imported` is the integer count of tickets created.
  - C-454/C-455 the header names `email`, `name`, `ticket_type` once each, any order and case, extra columns allowed; missing or wrong header 400 `validation_error`.
  - CSV import and cover upload on a cancelled event: 409 `event_cancelled`; allowed on a draft.
  - `user.email` is returned as typed at registration; uniqueness and login compare lower-cased.
  - Refund precedence (money.needs 4) and waitlist join precedence (orders.needs 1), as written in those files.
- [ ] Low: **money.needs 2** shared `buildPaidOrder`/`buildPendingOrder` in `src/shared/builders.ts`; **money.needs 3** one shared Idempotency-Key validator in `src/shared/` for orders and refunds (1 to 255 printable ASCII, else 400), so the two routes cannot drift.
- [ ] Pending Joey: webhooks.needs 3, whether a host that does not resolve is 400 at registration (asked in the project thread).

## Entries

| Source | Entry | Answer |
|---|---|---|
| door.needs 1 | ADR 0300 index row | done by triage (docs/adr/README.md) |
| door.needs 2 | Readings for C-431, C-454/455, cancelled event, C-473 header quoting | lead (ambiguities.md); taken by docs. C-473 quoting is already in ambiguities.md |
| identity.needs 1 | ADR 0100, 0101 index rows | done by triage (docs/adr/README.md) |
| identity.needs 2 | `UV_THREADPOOL_SIZE` | lead (docker-compose.yml) |
| identity.needs 3 | `user.email` case preserved | lead (ambiguities.md); taken by docs |
| identity.needs 4 | Name and email limits | taken by docs |
| events.needs N1 | Fastify 414 body | lead (src/app.ts) |
| events.needs N2 | NUL bytes in ids | lead (src/shared/) |
| events.needs N3 | Field readings and limits | taken by docs |
| events.needs N4 | ADR 0150 index row | done by triage (docs/adr/README.md) |
| money.needs 1 | Order, waitlist join and CSV import vs. event cancellation | info: already handled. Orders takes the event row `FOR SHARE` before the ticket types (orders.needs, ADR 0200) and door does the same for import (ADR 0300); `FOR SHARE` waits for the cancel's `FOR NO KEY UPDATE`. Triage rechecks when orders lands |
| money.needs 2 | Shared order builders | lead, low |
| money.needs 3 | Shared Idempotency-Key validation | lead, low |
| money.needs 4 | Refund readings | taken by docs; lead (ambiguities.md) |
| orders.needs 1, 2, 4, 5 | Waitlist precedence, no promotion after start, items order, free promotion webhooks | taken by docs |
| orders.needs 3 | Pay body readings | task: orders.md Follow-up T2 (a non-string `card_number` is `invalid_card`, per "Any other value"); the rest taken by docs |
| orders.needs lock order | Lock order note for money | info: money's cancellation already locks event, then orders, then ticket types (money.needs 1) |
| testwriter.needs 1, 2 | Gate conformance under the graders' env; restart test alone | task: gates.md Follow-up T1 |
| testwriter.needs 3 | Docker-backed checks | info for whoever reads gate output |
| testwriter.needs readings | 24 h token, idempotency 24 h, delivery-time DNS block | taken by docs |
| webhooks.needs 1 | ADR 0350 index row | pending: triage adds it when the file is on main |
| webhooks.needs 2 | Webhook readings | taken by docs |
| webhooks.needs 3 | Unresolvable host at registration | asked Joey; lead flips ambiguities.md if he agrees, then a webhooks task |
| gate (triage land, 11:50) | Flaky `tests/db/identity/orgs.test.ts` last-owner race | task: identity.md Follow-up T1 |
| docs thread (11:52) | SECURITY.md has no test that secrets stay out of logs | task: new lane logsafety (`tasks/logsafety.md`) |
