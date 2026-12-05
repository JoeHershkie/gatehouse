# 0001. TypeScript on Node 24, Fastify 5 and Postgres 18, with plain SQL

## Status
Accepted, 2026-12-05 11:30. Trigger: initial spec.

## Context
"Any language, framework, database and coding agent is allowed." The scored risks are overselling under concurrency, a balanced ledger and p95 under 500 ms with 50 clients, so the datastore must give row locks, constraints and transactions we can reason about.

## Decision
Node 24 runs TypeScript directly (type stripping, no build step), Fastify 5 serves the API and its OpenAPI document, and Postgres 18 holds all state, accessed with parameterised SQL through `pg`. Migrations are plain SQL files run by a one-shot compose service.

## Alternatives rejected
- An ORM: hides the locking (`FOR NO KEY UPDATE`, `SKIP LOCKED`) that the concurrency rules depend on.
- SQLite: one writer at a time and no row locks; the race tests would pass by accident and the load test would not.

## Consequences
Every query is visible and reviewable; serializers in `src/shared/serialize.ts` are the one place response shapes live. Revisit only if the load test shows a hot path the database cannot carry.

## Held by
`tests/db/schema.test.ts`, `tsconfig.json` (strict), `eslint.config.js`.
