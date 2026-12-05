# Gatehouse

Gatehouse is the backend API for a multi-tenant event ticketing platform: organizations create events and sell tickets, attendees buy them, and staff check people in at the door. It is a Node 24 and Fastify 5 service over Postgres 18, built in one day from [the spec](docs/spec/SPEC.md) by a team of coding agents.

## Run it

```bash
docker compose up
```

No `.env` and no exported variables are needed. The API listens on `http://localhost:8080`, every route is under `/api`, and the stack is ready when this returns `{"status":"ok"}`:

```bash
curl http://localhost:8080/api/health
```

A walk-through of the main flows (DST times, an order with a promo code, a booking fee and tax, an idempotent replay, a declined and a good card, check-in, a refund, a ticket transfer that replaces the code, the ledger, the CSV export), with every response captured from a real run: [docs/DEMO.md](docs/DEMO.md).

The OpenAPI document is served at `http://localhost:8080/openapi.json`. `docker compose down -v` resets all data; `docker compose restart` keeps it.

Settings the spec defines, with their defaults in `docker-compose.yml` (override any of them in the environment):

| Variable | Default | Meaning |
|---|---|---|
| `ORDER_HOLD_SECONDS` | `600` | How long a pending order holds inventory |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2` | Base delay of the webhook retry backoff |
| `WEBHOOK_ALLOWED_HOSTS` | empty | Hostnames exempt from the private-address block on webhooks |

## Architecture

```mermaid
flowchart LR
  client([API client]) -->|HTTP :8080 /api| app
  subgraph compose [docker compose up]
    secrets[[secrets: DB password, first boot]] --> db
    db[(Postgres 18)]
    migrate[[migrate: db/migrations]] --> db
    app[app: Fastify 5] -->|SQL| db
  end
  app -->|signed webhooks from the outbox| recv([org webhook receiver])
```

One app process and one database. Two addenda arrived during the day and are built in: nested teams (Addendum A), where staff in a team see only their teams' events and team leads handle refunds, the ledger and webhooks for the events they lead; and promo codes, fees and tax, reserved seats and ticket transfers (Addendum B). What each changed: [docs/SPEC-CHANGES.md](docs/SPEC-CHANGES.md).

Each feature area is one module under `src/modules/` (identity, events, teams, orders, promos, seats, money, transfers, door, webhooks), discovered by folder; the seams every module shares (auth, access checks, errors, pagination, response shapes, the webhook outbox) live in `src/shared/`. The spec's hardest rules are held by the database: a `CHECK` constraint makes overselling a ticket type impossible, a unique index makes a double charge impossible, another makes selling one seat twice impossible, a primary key lets each buyer use a promo code once, and triggers make the ledger append-only.

Components, data model, the order-creation flow and trade-offs: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Design decisions: [docs/adr/](docs/adr/README.md). Judgment calls where the spec is silent: [DECISIONS.md](DECISIONS.md).

## Repo map

| Path | What it is |
|---|---|
| **Product** | |
| `src/` | The API: `src/modules/` (one folder per feature area), `src/shared/` (the seams every module uses), `src/app.ts` and `src/server.ts` |
| `db/migrations/` | The schema, applied in order by the one-shot `migrate` service |
| `docker-compose.yml`, `Dockerfile` | The stack `docker compose up` starts |
| `tests/` | Unit, database, conformance and holdout suites |
| `docs/` | Architecture, security, load, decision records, the spec and its clause ledger |
| `DECISIONS.md` | Calls made where the spec is silent |
| **Harness** (how agents built it; not needed to run the app) | |
| `scripts/` | Landing (`scripts/land.sh`), worktree setup, spec trace and docs checks |
| `gates/` | Security, load, race and clean-clone boot gates (`gates/gate.sh`) |
| `tasks/` | One task file per lane, with its needs and done notes |
| `.claude/`, `antigravity/` | Agent definitions, skills and hooks; the second model's setup |
| `CLAUDE.md`, `PARALLEL.md`, `START-HERE.md`, `KICKOFF.md`, `HARNESS.md` | Rules and runbooks for the agents; [HARNESS.md](HARNESS.md) explains them for people |
| `transcripts/` | Agent session transcripts, secrets redacted |

## Testing

```bash
npm ci
make verify
```

`make verify` is the gate every change passed before it reached `main`: the spec ledger check (every clause in `docs/spec/clauses.json` is quoted from the spec), the docs check, lint and type check with zero warnings, unit tests, then database tests against a throwaway Postgres started by `scripts/with-db.sh` (needs Docker).

| Suite | Where | How to run |
|---|---|---|
| Unit | `tests/unit/` | `npm run test:unit` |
| Database | `tests/db/` | inside `make verify` |
| Conformance: black-box, written from the spec without reading `src/` | `tests/conformance/` | `npm run test:conformance` against a running stack |
| Holdout: a second black-box suite written by a different model family from the spec alone | `tests/holdout/` | against a running stack, through the gate's holdout hook ([HARNESS.md](HARNESS.md)) |
| Gates: secret scan, static analysis, image scan, clean-clone boot, API fuzzing, race and load scripts, OWASP ZAP | `gates/` | `gates/gate.sh all` |

Which clause each test covers: [docs/TRACEABILITY.md](docs/TRACEABILITY.md).

## Security

- Default deny: a route without a declared auth policy fails to register, and public routes are one allowlist (`src/shared/public-routes.ts`).
- Cross-tenant access is always 404: a missing org and a non-member get the same answer (`src/shared/access.ts`).
- A ticket's entry code is shown only to its current holder (and in the check-in response); a transfer replaces it, so the old code stops working at once.
- Passwords are stored only as salted scrypt hashes; more than 10 failed logins for one email in 60 seconds are refused with 429, and a wrong password and an unknown email get the same answer ([ADR 0100](docs/adr/0100-identity-passwords-and-lockout.md)).
- Bearer tokens are stored only as a SHA-256 hash, expire after 24 hours and can be revoked (`src/shared/auth.ts`).
- CSV exports are safe to open in a spreadsheet (formula cells are neutralised), and cover uploads are accepted only when their bytes are a PNG or JPEG.
- Logs redact the `Authorization` header and any `password`, `card_number`, `token` or `secret` field (`src/app.ts`).
- No credential is committed: the database passwords are generated on first boot into Docker volumes.
- Least privilege at runtime: the app connects as `gatehouse_app`, which is not a superuser, does not own the tables and may only read and append to the ledger; the `app` and `migrate` containers run as a non-root user on a read-only filesystem with every capability dropped, from an image without npm ([ADR 0004](docs/adr/0004-lead-least-privilege-runtime.md)).
- Every response carries `nosniff`, `Cross-Origin-Resource-Policy`, `Cache-Control: no-store` and a restrictive CSP; requests time out after 60 seconds.

## Scoring evidence

| Axis | Evidence in this repo |
|---|---|
| Hidden test suite | `tests/conformance/`, traced clause by clause in [docs/TRACEABILITY.md](docs/TRACEABILITY.md) |
| Security | [docs/SECURITY.md](docs/SECURITY.md) (threat model, each control with its test), the gate scans in `gates/`, decisions in [DECISIONS.md](DECISIONS.md) |
| Correctness under load | [docs/LOAD.md](docs/LOAD.md) (p95 per route under 50 clients and nine race scripts, from the final gate run), `ticket_types_no_oversell` and the other constraints in `db/migrations/`, [ADR 0002](docs/adr/0002-lead-inventory-counters.md) |
| Architecture and docs | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/adr/](docs/adr/README.md), this file |

## Known limitations

- [docs/TRACEABILITY.md](docs/TRACEABILITY.md) shows, clause by clause, which tests cover the spec and whether they pass on this commit; any clause not marked `pass` there is a known gap.

## How this was built

A lead agent turned the spec into a ledger of clauses (874 after both addenda, in `docs/spec/clauses.json`), a contract (schema, shared modules, compose stack) and one task file per module. Builder agents then work in parallel, each in its own git worktree, landing only through `scripts/land.sh`, which rebases, runs `make verify` and refuses files outside the builder's module. Tests come from a separate agent that never reads the app's source, and a different model family writes a second, holdout suite. Agent setup and where every harness file lives: [HARNESS.md](HARNESS.md). Every agent session's transcript, secrets redacted, is indexed in [transcripts/INDEX.md](transcripts/INDEX.md).
