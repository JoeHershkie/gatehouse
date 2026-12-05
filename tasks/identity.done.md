# identity lane: done

Landed on main: 1ebc58e (routes, unit and database tests, ADRs 0100 and 0101), 48a9517 (precedence test, scrypt rationale). The done-file commit follows.

## Acceptance
- Conformance (stack wt-identity, main at bb59f93): every test naming an identity clause passes, in `auth.test.ts`, `orgs-members.test.ts`, `load/members.test.ts`, `security/secrets.test.ts`, `security/injection.test.ts`, `runtime.test.ts`, `expiry/auth-window.test.ts` and `expiry/token.test.ts`. That file skips itself for opaque tokens; the 24 h lifetime is held by `tests/db/identity/auth.test.ts`.
- One test that also names identity clauses still fails: `security/routes.test.ts` "staff get 403 forbidden on every owner-only route". Every member route in it passes; it fails on `DELETE /api/orgs/{orgId}/webhooks/{webhookId}` (webhooks lane, not built yet when run).
- `make verify` green on both lands.

## Stubs
None. Requests to the lead are in `tasks/identity.needs.md` (ADR index rows, thread pool size, email case reading, field limits, the C-047 413 connection reset in `src/app.ts`).

## Follow-up T1 (flaky last-owner race test): done, landed 68c9a1b
- Reading: the spec wants 409 `last_owner` for the losing request whenever both arrived before either committed ("also when two owners demote each other at the same moment"; C-207's conformance test accepts only 409 for the losing demotion). The flake was the losing request reading its role after the winner committed (403 or 404). Member changes now authorise on the role the caller held when the request arrived; the locked re-check still refuses any write by a former owner. Recorded in ADR 0101 (amended in place, because a new ADR number would need a row in the lead-owned index before docs_check passes).
- Held by `tests/db/identity/owner-race.test.ts`, which forces the late ordering deterministically with a wrapped pool (failed 403 and 404 before the fix), and by the original race test raised to 30 rounds: 25 consecutive runs, 750 rounds, no failure.
- On the stack (wt-identity, main at 68c9a1b): `load/members.test.ts`, `orgs-members.test.ts` and `auth.test.ts` green three runs in a row; curl races give one success and one 409 every round; app log clean. The only failing fast-conformance test is still `security/routes.test.ts` "staff get 403 forbidden on every owner-only route" on `DELETE /api/orgs/{orgId}/webhooks/{webhookId}` (webhooks lane: 404 for an unknown webhook id where the test wants 403).
