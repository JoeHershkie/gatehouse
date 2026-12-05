# identity lane: done

Landed on main: 1ebc58e (routes, unit and database tests, ADRs 0100 and 0101), 48a9517 (precedence test, scrypt rationale). The done-file commit follows.

## Acceptance
- Conformance (stack wt-identity, main at bb59f93): every test naming an identity clause passes, in `auth.test.ts`, `orgs-members.test.ts`, `load/members.test.ts`, `security/secrets.test.ts`, `security/injection.test.ts`, `runtime.test.ts`, `expiry/auth-window.test.ts` and `expiry/token.test.ts`. That file skips itself for opaque tokens; the 24 h lifetime is held by `tests/db/identity/auth.test.ts`.
- One test that also names identity clauses still fails: `security/routes.test.ts` "staff get 403 forbidden on every owner-only route". Every member route in it passes; it fails on `DELETE /api/orgs/{orgId}/webhooks/{webhookId}` (webhooks lane, not built yet when run).
- `make verify` green on both lands.

## Stubs
None. Requests to the lead are in `tasks/identity.needs.md` (ADR index rows, thread pool size, email case reading, field limits, the C-047 413 connection reset in `src/app.ts`).
