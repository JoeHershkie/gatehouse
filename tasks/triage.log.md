# Triage log

The triage thread reads every `tasks/*.needs.md` (on main and in lane worktrees) and every finding in `docs/audit/`, and records each answer here, so lanes never get a conflict in their own needs file. Each entry is: done by triage (commit), a task (the task file it went to), lead (contract-owned, listed under Lead actions), taken by docs (a DECISIONS line), or refused (reason).

## Lead actions (contract files only triage cannot change)

- [ ] identity.needs 2: add `UV_THREADPOOL_SIZE: "16"` to the app service environment in `docker-compose.yml`. Password hashing runs on the libuv pool (default 4 threads, shared with DNS lookups for webhooks), so logins under the 50-client p95 load queue behind 4 threads.
- [ ] door.needs 2, identity.needs 3: readings to append to `docs/spec/ambiguities.md` as decided. Triage judges none needs a room question: the spec leaves the detail open and each lane picked the literal reading.
  - C-431 `imported` is the integer count of tickets created.
  - C-454/C-455 the header names `email`, `name`, `ticket_type` once each, any order and case, extra columns allowed; missing or wrong header 400 `validation_error`.
  - CSV import and cover upload on a cancelled event: 409 `event_cancelled`; allowed on a draft.
  - `user.email` is returned as typed at registration; uniqueness and login compare lower-cased.

## Entries

| Source | Entry | Answer |
|---|---|---|
| door.needs 1 | ADR 0300 index row | done by triage (docs/adr/README.md, door table) |
| door.needs 2 | Readings for C-431, C-454/455, cancelled event, C-473 header quoting | lead (ambiguities.md); taken by docs (DECISIONS). C-473 quoting is already in ambiguities.md |
| identity.needs 1 | ADR 0100, 0101 index rows | pending: triage adds them once identity lands (the files are not on main yet) |
| identity.needs 2 | `UV_THREADPOOL_SIZE` | lead (docker-compose.yml) |
| identity.needs 3 | `user.email` case preserved | lead (ambiguities.md); taken by docs |
| identity.needs 4 | Name and email limits | taken by docs |
