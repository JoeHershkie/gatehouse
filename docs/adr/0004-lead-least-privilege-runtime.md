# 0004. Least-privilege runtime: a restricted database role and a locked-down container

## Status
Accepted, 2026-12-05 12:40. Trigger: security pass.

## Context
The app connected to Postgres as the role `POSTGRES_USER` creates, which is a superuser. All SQL is parameterised, but if one injection ever slipped in, a superuser can disable the ledger's append-only triggers, read server files or run programs with `COPY ... TO PROGRAM`. The runtime image also carried npm, yarn and corepack, which the app never runs; npm's bundled `tar` had HIGH CVEs in an image scan. The app and migrate containers ran with a writable root filesystem and the default Linux capabilities.

## Decision
- `src/migrate.ts` creates the role `gatehouse_app` (no superuser, no CREATEDB, CREATEROLE or BYPASSRLS) after every migration pass and grants it SELECT, INSERT, UPDATE and DELETE on the app tables, except `ledger_entries` (SELECT and INSERT only) and `app_config` (SELECT only). The tables stay owned by the migration role, so the app role cannot alter them or their triggers.
- The `secrets` service generates a second password at first boot into its own volume, `app-secrets`. Migrate sets it on `gatehouse_app`; the app mounts only that volume, so it never sees the superuser password. Nothing new is needed to boot: `docker compose up` still works with an empty environment.
- The runtime image is a second build stage without npm, yarn or corepack. `app` and `migrate` run with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges` and a tmpfs `/tmp`.

## Alternatives rejected
- `SET ROLE` on each connection: injected SQL could `RESET ROLE`.
- One password for both roles: the app container would then hold the superuser's password.
- Hardening the `db` service the same way: the Postgres entrypoint needs its capabilities to switch users, and it is a stock image.

## Consequences
A new table is granted to the app automatically by the next migrate run. A new table that must be append-only or read-only needs its own REVOKE in `grantAppRole`. Database tests still connect as the throwaway database's superuser; the conformance suite exercises the restricted role through compose.

## Held by
`tests/db/privileges.test.ts`; `gates/gate.sh image` (Trivy image scan, non-root user, read-only and capability checks, app not connecting as the superuser).
