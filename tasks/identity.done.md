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

## Follow-up T2 (staff 403 before the target lookup) and T3 (oversized login email): done, landed 82f4652
- T2: `authorizeChange` now checks the caller's membership (404), then their role (403), then the target membership (404), so staff get 403 `forbidden` on PATCH and DELETE members whether or not `userId` is a member. Held by the database test "staff get 403 forbidden on member changes whether or not the target is a member", which failed with 404 before the change.
- T3: login with an email longer than 254 characters (the registration limit, so no account can have it) hashes against the dummy like any unknown email and returns the same 401 `unauthenticated`, without recording a `login_failures` row. Held by the database test with a 12 KB email that does not compress (the 500 only shows for incompressible input: 12 KB of one repeated letter fits the btree limit after compression) and a multibyte one; it failed with 500 before.
- On the stack (wt-identity): curl gives 403 for staff on a non-member and an unknown `userId`, 404 for an owner on a non-member, 401 for a 12 KB login email, 400 for a non-string one; no 5xx and no warnings in the app log. `auth`, `orgs-members`, `load/members` and `security/routes` conformance files: 98 pass, 1 fails (C-132, webhooks, below).
- Full conformance suite (gates/gate.sh all on main 8aa8ae9 plus T2 and T3): failing are C-052 (event cancel), C-132 (webhook delete) and C-530 (webhook host), none on identity routes. C-052 and C-132 expect 404 for staff on an unknown sub-resource, the opposite of the recorded precedence answer that T2 follows (needs item 6).

## Follow-up T4 (undo T2), T5 (session pruning), T6 (concurrent correct logins) and Twist 1: done
- T4, landed 9891333: member changes look up the target before the role check again, so staff naming a non-member or unknown `userId` get 404 and staff naming a real member get 403 (SPEC.md order 401, 404, 403). T2's database test is replaced by "member changes check 404 before 403 ...", which failed with 403 before the change.
- T5, landed 43daae4: the identity pruner (`stalePruner` in `lockout.ts`, every 60 s) also deletes sessions that expired or were revoked more than a day ago. Database test "the pruner deletes sessions expired or revoked more than a day ago and keeps the rest". On the stack, a revoked session backdated two days was gone after the next tick.
- T6 / C-191, landed 88f70f8: login no longer reserves a failure row before the password check. It is 429 at once if the email already has 10 failures in the window. Otherwise it checks the password, then settles: a correct password succeeds unless 10 failures have landed meanwhile, and a wrong one is counted under the per-email advisory lock (401) or refused (429). Database test "30 concurrent logins with the right password all succeed, and failures still lock after 10" failed before the change; the 20-concurrent-wrong-passwords test still gives exactly 10 × 401. ADR 0100 amended in place.
- Twist 1 / C-633, landed d1b7fdb: removing a member already drops their team memberships through `team_memberships_org_member ... ON DELETE CASCADE`, inside the member-delete transaction. Database test "removing a user from the org removes them from every team in it and keeps the other org's teams" holds it. The lead's move of `member-routes.ts` onto the access policy has not landed yet, so identity did not touch it.

## Conformance (stack wt-identity, main at d1b7fdb)
- The 17 files naming identity clauses: 282 pass, 7 skip, 1 fails: C-039 "ids ... (one over 300 characters) still get 401 on every non-public route", from `maxParamLength: 300` in `src/app.ts` (lead-owned; needs item 9).
- Whole suite, run once: the other failures are on routes outside identity (C-463 CSV import NUL, C-337 idempotency precedence, C-049 injection on `?q=`/`?org=`, C-535/C-536 p95 latency on orders, attendees and ledger, measured on a Mac shared with other stacks).

## Stubs
None.

## Twist 1 update (lead, 13:17): member routes on the access policy: done, landed aea79f5
- `src/modules/identity/member-routes.ts` no longer calls `requireMember`, `requireOwner` or `memberRole`. List members: `orgAccess` (404 for non-members). Add member: `requireOrgOwner(await orgAccess(...))`. PATCH and DELETE: `orgAccess`, then the role held on arrival (T1, kept: a caller whose ownership was taken after they arrived still counts as owner, so the losing side of a mutual demotion is 409 `last_owner`), then the target lookup (404), then `requireOrgOwner`. Identity has no call site of `requireMember` or `requireOwner` left, so the lead may delete them once the other lanes have moved.
- Database test "a team lead who is org staff still gets 403 on every member route, lists the org as staff, and never counts as an owner" (characterisation: the change is structural, behaviour unchanged). All 34 identity database tests pass, including the deterministic owner-race tests.
- On the stack (wt-identity, main at aea79f5): curl gives 201 add, 200 staff list, 404 outsider list, 403 staff add and change, 404 outsider change, 409 `last_owner`, 204 remove, 401 with no token; app log clean.
- Conformance: the 15 files naming identity and membership clauses (auth, orgs-members, team-members, load/members, load/login, security/routes, security/secrets, tenancy/*, runtime, expiry/auth-window, expiry/token): 311 pass, 2 skip, 0 fail. Whole suite run once: 884 pass, 60 skip, 0 fail.

## Stubs
None.

## Follow-up T7 (login password over 1,024 characters): done, landed ba04427
- Login checks the password against the same TypeBox `maxLength` registration uses (`mayBeStoredPassword` in `schemas.ts`, code points, before NFC). A longer one skips the user lookup and scrypt and settles as a failed login: 401 `unauthenticated`, the same body as any failed login, counted toward the lockout. With an oversized email as well, nothing is hashed (that path records nothing, as in T3). A non-string password is still 400. ADR 0100 amended in place.
- Held by database tests that count `scrypt` calls through `syncBuiltinESMExports`. They failed before the change (12 calls and 1 call, where 0 are expected): "a login password over 1,024 characters is never hashed, is the same 401, and counts toward the lockout" (100 KB password, ten of them lock the account) and "a password of 1,024 characters outside the BMP registers and logs in, and one character more is refused unhashed". A unit test checks that the login bound and registration's agree for ASCII, Latin-1 and astral characters at 10, 1,023, 1,024, 1,025, 2,048 and 102,400 characters.
- On the stack (wt-identity): 100 KB passwords get 401 in about 6 ms. Ten of them, the last being 1,025 emoji, lock the email: a wrong password and then the right one both get 429. A non-string password gets 400, and a 1,024-emoji password registers (201) and logs in (200). The app log has no warnings.
- Conformance at ba04427: the 18 files naming identity clauses give 438 pass, 4 skip, 0 fail. Whole suite run once: 1,295 tests, 71 skip, 1 fail. The failure is C-536/C-546 "order creation p95 under 500 ms" (501 ms over 1,098 requests on a Mac shared with other stacks; orders lane, not identity).

## Stubs
None.
