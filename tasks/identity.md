# Lane: identity

- Goal: accounts, tokens, orgs and memberships exactly as SPEC.md "API: auth, orgs and members" states, with the login lockout and the last-owner rule holding under concurrency.
- Owns: `src/modules/identity/` `tests/unit/identity/` `tests/db/identity/`
- Reads: docs/spec/SPEC.md (Runtime contract; Domain model and roles; API: auth, orgs and members), docs/spec/contract.md, docs/spec/ambiguities.md (A1), src/shared/ (auth.ts issueToken/revokeToken, access.ts, serialize.ts user/org/member, pagination.ts, validate.ts, route.ts), db/migrations/001_schema.sql (users, sessions, login_failures, orgs, memberships).
- Acceptance: every conformance test naming a clause in the "API: auth, orgs and members" sections passes, plus the Domain-model permission clauses for membership management; `make verify` green.
- Out of scope: event, order and webhook routes. Token checking on other routes is already in src/app.ts.
- Notes:
  - Register through `src/modules/identity/index.ts` (`export const module: AppModule`). Routes declare `auth: "user"` unless they are register/login (already in PUBLIC_ROUTES).
  - Tokens come only from `issueToken` and end with `revokeToken` (logout revokes only the token used). The token is returned once and never logged.
  - Passwords: a slow salted hash with a modern KDF, constant-time comparison. Login failure messages are identical whether or not the email exists, and the timing must not tell them apart (hash against a dummy when the user is missing).
  - Lockout: count failures per lower-cased email in a sliding 60 s window in the database (login_failures), so it survives restarts and holds across concurrent requests; the 11th attempt is 429 even with the right password (ambiguities A1).
  - Last owner: demotion and removal take a lock on the org's owner set in one transaction, so two owners demoting each other at once leave one owner (`FOR NO KEY UPDATE` on rows other rows reference, per CLAUDE.md).
  - Org lists include the caller's `role`; member lists are `{user, role}`. Non-members get 404 for anything in the org, members without the right get 403.
- ADR: 0100-0149

## Follow-up T1 (from triage, top priority: it fails `make verify` at random for every lane)
- `tests/db/identity/orgs.test.ts` "two owners demoting or removing each other at the same moment leave exactly one owner" failed in a land gate at round 7 with `[204, 'not_found']` where it expects `[204, 'last_owner']`. When the second request is authorised after the first commits, its caller is no longer a member (DELETE rounds: 404) or no longer an owner (PATCH rounds: 403), which access-first precedence (ADR 0003) makes correct. The outcome depends on timing, so the test is flaky.
- Decide which outcome the spec wants for the late request, make the app and the test agree, and keep the invariant the test exists for: exactly one success and exactly one owner left, every round. Run the test in a loop (at least 20 times) before landing to show it no longer flakes. Same Owns as above.
- The conformance suite's reading of C-207 (tasks/testwriter.needs.md): for two owners demoting each other at once it expects one 200 and one 409 `last_owner`, never 403, because the loser was an owner when it asked; for two owners removing each other it also accepts 404 for the loser. Match that.

## Follow-up T2 (from triage, docs/spec/ambiguities.md "Owner-only routes on a sub-resource")
- `PATCH` and `DELETE /api/orgs/{orgId}/members/{userId}`: staff get 403 `forbidden` whether or not `userId` is a member. Today `authorizeChange` in `src/modules/identity/member-routes.ts` looks the target up first, so staff naming a non-member get 404. Order: caller's membership (404), then role (403), then the target membership (404). Add a database test for staff with a non-member `userId` that fails before the change. Same Owns as above.

## Follow-up T3 (from triage, logsafety.needs 2): login with an oversized email is a 500
- `POST /api/auth/login` with an email of about 12 KB returns 500 `internal_error`: the `login_failures` insert exceeds the btree row limit on `login_failures_email_time` (Postgres 54000). A client input must never give a 5xx (C-557). Pick the outcome that keeps the identity readings consistent (login validates no email shape today, so 401 `unauthenticated` without recording the failure is the closest; 400 `validation_error` is also allowed by C-557), and add a database test with a 12 KB email that fails before the change. Same Owns as above.

## Follow-up T4 (from triage, 12:35): undo T2, 404 before 403 again
- T2 was wrong. SPEC.md says "return the first that applies in this order: 401, 404, 403, 400, then 409", so staff naming a `userId` that is not a member get 404 (conformance C-052). If 45bf7fb has landed, revert it; if not, drop it. Staff on a real member still get 403. T1 (role held on arrival for the last-owner race) and T3 (oversized login email) stay. Same Owns.

## Follow-up T5 (from triage, lead-security.needs 1; low)
- `sessions` rows are never removed. Have the existing pruner in `src/modules/identity/lockout.ts` also delete sessions expired or revoked more than a day ago, with a database test. Same Owns as above.

## Follow-up T6 (from triage, Gemini audit 12:29 item 1; do before T5)
- 20 concurrent logins with the right password give 6 × 429 `rate_limited` with no failed login at all: the failure row is reserved before the scrypt check, so pending correct logins count toward the limit. A load test that logs many clients into one account would hit it. The spec counts only failed logins ("More than 10 failed logins ... returns 429"). Keep the per-email limit exact for wrong passwords under concurrency, but decide a correct password's 429 only from failures that actually failed (not pending reservations). Add a database test: 20 concurrent correct logins all get 200, and the existing "11th failed attempt" concurrency test still holds. Same Owns as above.

## Twist 1 (Addendum A, teams; lead contract land)
- Removing a user from the org removes their team memberships through the foreign key in `db/migrations/002_teams.sql` (`ON DELETE CASCADE`), in the same transaction as the membership delete. The lead moves `member-routes.ts` off `requireMember`/`requireOwner` onto the policy (members stay owner-only). `GET /api/orgs` still returns the caller's org `role`; `last_owner` still counts only org owners (team roles never count). Acceptance: C-633, and every identity clause stays green.
- Update (lead, 13:17): the contract is on main (69947e6, ADR 0005): `orgAccess`, `requireVisibleEvent`, `visibleEventsSql`, `ledEventsSql`, `requireRefundRight`, `requireOwnerOrLead`, `requireOrgOwner`, `managesTeam`, `mayCreateEventInTeam`, `mayMoveEvent` in `src/shared/access.ts`; `enqueueWebhookEvent` already takes the event id at every caller. To land Teams sooner, THIS LANE moves its own call sites listed above onto those functions (not the lead), with database tests through `addTeamMember`, `buildTeam`, `setEventTeam` in `src/shared/builders.ts`. `requireMember` and `requireOwner` stay until every lane has moved. Do this first, then any open follow-ups below it.

## Follow-up T7 (triage, 16:05; Gemini audit 15:57 item 11; low): a login password over 1,024 characters is never hashed
- `LoginBody.password` has no length bound, so a 500 KB password goes through `normalize("NFC")` and `scrypt` (140 ms each) before the 401. No stored password is longer than 1,024 characters ("Passwords are 10 to 1,024 characters"), so a longer one cannot match: answer it 401 `unauthenticated` without hashing, as a wrong password, and count it as a failed login like any other. Keep 400 only for a non-string. Database test with a 100 KB password: 401, and it counts toward the lockout.
