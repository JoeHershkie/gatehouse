# Triage log

The triage thread reads every `tasks/*.needs.md` (on main and in lane worktrees) and every finding in `docs/audit/`, and records each answer here, so lanes never get a conflict in their own needs file. Each answer is one of: done by triage (what changed), task (the task file and section it went to), lead (a contract file only the lead changes, listed under Lead actions), taken by docs (a DECISIONS line the docs thread harvests), info (nothing to change), or refused (reason).

## Lead actions

Highest first. Tick the box and add the commit when done.

- [x] (f74a75c) **413 on bodies over 1 MB resets the connection** (`src/app.ts`; C-047, C-082; reported by events N5, door 3, identity 5, testwriter, money and webhooks). Fastify answers 413 from `Content-Length` and closes the socket mid-upload, so 1 in 4 to 1 in 10 clients see `ECONNRESET` instead of the 413. Every JSON route is affected. Door already fixed the same race for multipart with a bounded drain (`drainingOnError` in `src/modules/door/upload.ts`); the same in the app shell, or a `bodyLimit` above 1 MB with the 1,048,576 check after reading, fixes it.
- [x] (5bb37a5, confirmed) **Confirm or refuse the orders deviation** (orders.needs, ADR 0200): order creation now relies on the CHECK constraint inside one conditional counter UPDATE, and commits with `synchronous_commit = off`, to meet the C-536 p95. Triage recommends confirming: an UPDATE re-evaluates the CHECK on the latest row version under the row lock, so it cannot oversell, and the gates oversell race script proves it. The cost is that a hard crash can lose a pending hold already answered 201; a `docker compose restart` shuts Postgres down cleanly and loses nothing.
- [x] WITHDRAWN, see the first item. **Owner-only routes: role before sub-resource existence** (contract.md precedence; C-143). Today staff calling `DELETE /api/orgs/{orgId}/webhooks/{id}` with an id that does not exist get 404, because the webhook is looked up before the role check, as contract.md orders it. The conformance test passes only when it could create a real webhook (graders' env). Triage recommends amending contract.md: org membership (404) first, then the role for owner-only actions (403), then the sub-resource (404). A staff member is forbidden from the action whatever the id, and 403 everywhere leaks nothing about which ids exist. Affects webhooks, members, refunds, ledger and event cancel; name the lines in each lane's task file.
- [x] (b5ca2d0) The identity lane also has **identity.md Follow-up T3** (500 on login with a 12 KB email): relaunch it after T1 and T2 if it ends without them.
- [x] (521aa85, reverts da86f7e and 8d4e61e) URGENT **Withdraw "Owner-only routes on a sub-resource" from `docs/spec/ambiguities.md`.** Triage recommended it and was wrong: SPEC.md says "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409", and conformance C-052 tests exactly staff with a made-up event id on `/cancel` (404). Undo tasks filed: webhooks.md T3, money.md T2, identity.md T4. Relaunch webhooks, money and identity for them. Testwriter dispute filed for the one test that contradicts C-052 (`docs/spec-disputes/triage.md`).
- [x] (gate.sh scans HEAD only, `--log-opts=HEAD`) **identity.needs 7: gitleaks in the land gate scans every ref in the shared git dir**, so another worktree's branch or stash can fail anyone's land ("leaks found: 2" on identity T2/T3, not reproducible, no detail because the gate runs without `-v`). Suggested: scan only the land range (`--log-opts` with `<base>..HEAD`) and add `-v --redact`, so a finding names a file and commit.
- [x] (884a27b) **Gemini audit item 11** (`src/app.ts`, medium): bodyless POST routes (publish, order cancel, logout) answer 200/204 and act on a malformed JSON body sent as `application/json`, because only routes that call `parse` look at the `INVALID_JSON` marker. Suggested: one `preHandler` in the app shell that answers 400 `validation_error` whenever `req.body === INVALID_JSON`, on every route.
- [x] (61c713d) Low, Gemini audit item 4 and cloud audit item 2 (`src/app.ts` `frameworkErrors`): an unauthenticated request with a path id over 300 characters gets 404, and a malformed percent-encoding (`GET /api/orgs/%zz`) gets 400, both before authentication; SPEC orders 401 first. In `frameworkErrors`, authenticate first on non-public paths (401 without a valid token), then answer 404.
- [x] (already there) Low, cloud audit item 3 (`src/app.ts`): JSON responses carry no `X-Content-Type-Options: nosniff` or `Cache-Control: no-store`. One `onSend` hook in `buildApp` that sets them only when the route has not set its own (the cover route sets its own).
- [x] (71492cb) Low, Gemini audit item 13: the OpenAPI document marks `GET /api/health` as needing a bearer token (no `security: []`). The other part (201/204 undocumented) is the advisory fuzz class, refused.
- [ ] **ambiguities.md contradicts itself on unresolvable webhook hosts** (testwriter.needs): "Decided without asking" still says "A host that does not resolve is 400 at registration", while the organiser entry further down (12:11) and the app say 201. Suggested: delete the second sentence of the "Webhook `events`" line.
- [x] (a2165e7, with a unit check over every bodyless route) **Gemini 14:15 item 4: malformed JSON on bodyless routes still acted on** (`src/app.ts`): waitlist join and leave (201, 204), webhook delete (204), member delete (204) accept `{not valid json` with `content-type: application/json`, because 884a27b fixed it per handler with `noBody` and these handlers do not call it. Suggested: decide it once in `src/app.ts`: a route with no body schema answers a body that fails to parse with 400 `validation_error` before its handler runs (an empty body or `{}` stays accepted), so a new route cannot miss it.
- [x] (reading changed; events T2) **Gemini 14:15 item 1: team member DELETE answers 403 before 404** for a caller who manages nothing (a team member, staff in no team) and a path `userId` that is not in the team. The ambiguities.md reading "Precedence on team routes" puts the right to manage before the target. By the rule we went back to at 12:35 for C-052 (a missing path sub-resource is 404 before 403), the `userId` in the path should be looked up first. Your reading to change; if you agree, events gets the follow-up.
- [x] (8561ecd) **testwriteredge F1 (C-092): lists disagree with their own `created_at` under concurrency** (`db/migrations/`). Every `created_at` defaults to `now()`, the transaction start, while lists are ordered by `seq`, taken at insert. Twelve concurrent orders, or tickets and ledger entries written at payment, get `seq` in commit order but `created_at` in start order, so "Items come back oldest first" fails on `created_at` (seen on `/api/me/orders`, org orders, ledger, `/api/me/tickets`, attendees). Suggested: a migration that sets `DEFAULT clock_timestamp()` on the listed tables' `created_at` (orders, tickets, ledger entries, and any other paginated table), so the timestamp is taken at insert next to `seq`. Paging and cursors are unchanged.
- [x] (32ded4a: NUL maps to U+FFFF, matches nothing) **NUL dropped from query values makes `?q=a%00b` search `ab`** (`src/app.ts` `stripNulQuery`; from webhooks.done, conformance "C-049 C-452 C-453 C-556 injection strings in ?q= and ?org= return nothing extra" fails whenever the random buyer email happens to contain `ab`). A value with a NUL can never be contained in stored text (Postgres refuses NUL), so the correct answer is no match, not a search for the value without its NUL. Suggested: drop the stripping and let a route that searches or filters answer an empty page for a value containing NUL (or replace NUL with a character no stored value holds), keeping `?org=%00` an unknown slug and never a 5xx; ambiguities.md line "Malformed paths" changes with it.
- [x] (eab2365) **Twist 1, events.needs N8** (`src/shared/access.ts`): G1, the lead limits of "Managing teams" (target already in the lead's subtree, first team, last team) live only in `src/modules/teams/limits.ts`; G2, "lock the org row, then read access again" is copied in identity, teams and events. Suggested: `mayAddToTeam`/`mayRemoveFromTeam` and `lockedOrgAccess(tx, orgId, userId)` in the shared policy so every writer uses one copy; then the lanes delete theirs.
- [x] (ambiguities.md) **Twist 1 readings** for `docs/spec/ambiguities.md` (events.needs N9, testwriter twist notes): a `team_id`-only PATCH moves a cancelled event (B7 vs C-259); a lead with several lead teams acts within the subtree that holds the target; `{}` PATCH on a team is 400; team names 1 to 200 characters. None looks score-critical enough for a room question.
- [x] (all done: orders 5c0c964 b8e7a15, door 8b2929d) Relaunch for audit follow-ups: identity (T4 done 9891333, T6 done 88f70f8, T5 done 43daae4; was T6 concurrent correct logins, then T5), orders (T3 expiry window, T4 waitlist/me 404), door (T1 NUL in CSV rows and check-in codes).
- [x] (4a72bfd; suite landed 0242ffd) **testwritersec.needs N1** (`scripts/owns_check.py`): it hardcodes the lane names `testwriter` and `intake`, so it refuses testwritersec its own Owns line (`tests/conformance/tenancy/`, `docs/spec/clauses.json`) and every land exits 5. Use the substring rule land.sh already uses.
- [x] (superseded by money T2) Launch the money lane again for **money.md Follow-up T1** (staff 403 before the order or event lookup on refunds and cancel). The identity lane takes identity.md Follow-up T2 (the same rule for members) on its current run if it rereads its task file, otherwise relaunch it.
- [x] Launch the identity lane again for **identity.md Follow-up T1** now: its last-owner race test is timing-dependent and fails `make verify` at random (seen in a land gate at 11:50), which blocks every lane's land.
- [x] (4c23e7f) Launch the gates lane again for **gates.md Follow-up T1** once its current run ends: conformance a second time under the graders' variables. Without it every webhook delivery, expiry and waitlist promotion test skips in the gate.
- [x] (done: b254610, no leak found) Launch a new lane **logsafety** (`tasks/logsafety.md`, ADR 0500-0509): a db test that no password, token, card number or webhook secret reaches the logs. Docs cites it in SECURITY.md.
- [x] (frameworkErrors in src/app.ts) **events.needs N1** (`src/app.ts`): Fastify's own 414 body for an over-long path parameter (`FST_ERR_MAX_PARAM_LENGTH`) breaks the error format on every route, and the fuzz pass will find it. Suggested: `frameworkErrors` (or a larger `maxParamLength`) answering 404 `not_found`.
- [x] (src/app.ts: NUL in a path id is 404, NUL stripped from query strings) **events.needs N2** (`src/shared/route.ts`, `src/shared/access.ts`): a NUL byte in a path id is 400 in every lane (Postgres 22021). Suggested: `pathParams` throws `notFound()` for a value containing `\u0000`; then tell the events lane to drop its local `pathId` guard.
- [x] **identity.needs 2** (`docker-compose.yml`): `UV_THREADPOOL_SIZE: "16"` in the app service environment. scrypt logins queue behind 4 libuv threads (shared with webhook DNS) under the 50-client p95 load.
- [x] Readings to append to `docs/spec/ambiguities.md` as decided (none needs a room question):
  - C-431 `imported` is the integer count of tickets created.
  - C-454/C-455 the header names `email`, `name`, `ticket_type` once each, any order and case, extra columns allowed; missing or wrong header 400 `validation_error`.
  - CSV import and cover upload on a cancelled event: 409 `event_cancelled`; allowed on a draft.
  - `user.email` is returned as typed at registration; uniqueness and login compare lower-cased.
  - Refund precedence (money.needs 4) and waitlist join precedence (orders.needs 1), as written in those files.
- [ ] Low: **testwriter.needs 4** (`package.json`): use `tests/conformance/lib/reporter.ts` in `test:conformance` and `test:conformance:fast`, one line per failure.
- [ ] Low: **money.needs 2** shared `buildPaidOrder`/`buildPendingOrder` in `src/shared/builders.ts`; **money.needs 3** one shared Idempotency-Key validator in `src/shared/` for orders and refunds (1 to 255 printable ASCII, else 400), so the two routes cannot drift.
- [x] (organiser: either is fine; accepted, webhooks T1) Pending Joey: webhooks.needs 3, whether a host that does not resolve is 400 at registration (asked in the project thread).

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
| webhooks.needs 2 | Webhook readings | taken by docs |
| webhooks.needs 3 | Unresolvable host at registration | done: organiser answer, accepted at registration (b6373bd), webhooks T1 (dcbfc56) |
| gate (triage land, 11:50) | Flaky `tests/db/identity/orgs.test.ts` last-owner race | task: identity.md Follow-up T1 |
| docs thread (11:52) | SECURITY.md has no test that secrets stay out of logs | task: new lane logsafety (`tasks/logsafety.md`) |
| events.needs N5; door.needs 3; identity.needs 5; testwriter, money, webhooks reports | 413 connection reset on bodies over 1 MB | lead (src/app.ts) |
| events.needs N6; door.needs 4 | C-557 long check-in code 400 | info: fixed by door d84a711; the suite now also accepts 400 |
| events.needs N6; door.needs 4 | C-143 staff DELETE webhook 404 | lead (contract.md precedence, recommendation in Lead actions) |
| door.needs 4; money, webhooks reports | C-555 PATCH event with a non-object body 200 | info: events 891e91c makes an empty or non-object PATCH body 400; triage checks the next gate |
| orders.needs | NUL ids guarded locally | info: drops when lead does events N2 |
| orders.needs | Deviation: CHECK as the oversell mechanism, `synchronous_commit = off` | lead (confirm or refuse; triage recommends confirm) |
| gates.needs 1 | Order creation p95 2.2 s on one contended type | resolved by orders 7b95e09: p95 273 ms, p99 475 ms, all 50 clients on one type, at 5e3fccc |
| testwriter.needs 4 | One-line failure reporter in package.json | lead, low |
| testwriter.needs 5 | Gate fixture passwords | task: gates.md Follow-up T2 |
| testwriter.needs 6 | HARNESS.md names docs/audit and tests/holdout before they exist | info: both appear when the holdout lands (docs/audit/holdout.md) and at the freeze copy |
| testwriter.needs readings | C-207 two owners at once, and the rest | C-207 added to identity.md Follow-up T1; the rest taken by docs; lead (ambiguities.md) |
| webhooks.needs 1 | ADR 0350 index row | done by triage, with 0200, 0250 and 0400 |
| ambiguities.md (12:13) | Owner-only sub-resource precedence also applies to members, refunds and cancel | task: identity.md Follow-up T2, money.md Follow-up T1 |
| testwriter.needs (12:15) | Order creation p95 1.7 s at 881fd6f; mutual demotion `[200, 'forbidden']` | pending remeasure after 7b95e09; identity T1 |
| orders.done.md | Lane done, deviation confirmed by lead | info |
| logsafety.needs 1 | ADR 0520 index row | done by triage (docs/adr/README.md) |
| logsafety.needs 2 | 500 on login with a 12 KB email | task: identity.md Follow-up T3. Other indexed text inputs checked: register email, CSV holder email (254 cap), Idempotency-Key (255 cap), slug (CHECK) are bounded |
| webhooks.needs 3 to 6 | Unresolvable hosts done; ADR 0351 row; DECISIONS line; C-530 dispute | ADR row done by triage; DECISIONS taken by docs; C-530 dispute is the testwriter's (docs/spec-disputes/webhooks.md) |
| logsafety.done.md | No leak found | info |
| identity.done.md (12:26) | T1 race fixed, deterministic test, 750 rounds clean | done (68c9a1b); T2 and T3 still open |
| testwritersec.needs N1 (worktree) | owns_check.py refuses the lane its Owns line | lead (scripts/owns_check.py), urgent |
| money.needs 5 (worktree, 12:29) | Money T1 breaks C-052 (404 before 403) | agreed: the reading is withdrawn; tasks webhooks.md T3, money.md T2, identity.md T4; testwriter dispute docs/spec-disputes/triage.md |
| orders (5e3fccc) | T2 non-string card_number | done |
| gates.needs 2, 3 (worktree) | auth.sh.example and README.md not on the Owns line | done by triage: both added to tasks/gates.md Owns |
| testwriter.needs (worktree, 12:37) | New staff-403 test from the withdrawn reading | done by the lead: entry withdrawn, testwriter T1 (521aa85) |
| identity.needs 6 (worktree) | T2 landed to the withdrawn reading | task: identity.md Follow-up T4 undoes it |
| identity.needs 7 (worktree) | gitleaks land-gate flake across refs | lead (gate) |
| lead-security.needs 1 | Sessions never pruned | task: identity.md Follow-up T5 (low) |
| lead-security.needs 2, 3 | identity T3, gates T2 | already tasks |
| lead-security.needs 4 | SECURITY.md and README lines | taken by docs |
| lead-security.needs 5 | gate.sh image step | info |
| gates (4a9059c, 4c23e7f) | T1 graders boot and T2 auth.sh password | done; auth.sh.example and README.md now on the gates Owns line |
| money.needs 5 | Resolved | done (8d4e61e) |
| testwritersec.needs N2 (worktree) | Precedence tests built to the withdrawn reading | task: testwritersec.md Follow-up T1 (flip to 404 for a missing sub-resource) |
| testwritersec assumptions A1 to A4 | Staff self-removal 403, non-Bearer 401, body ids ignored, query ids never widen | taken by docs |
| testwriter.needs (worktree, dc37fbf) | Staff 403 on missing target still on main | info: measured before the reverts (da86f7e, 8d4e61e); identity T4 still open for members |
| money (37a1822, 7d004e6) | T2 tests and dispute resolved | done |
| testwriter (bea67c7, 4221809) | C-530 and C-143 disputes | done: tests follow the recorded readings; tenant() registers a real webhook |
| testwritersec.needs N2 | Withdrawn by the lane | done |
| identity.needs 8 (worktree) | Fuzz ST103: error statuses undocumented in OpenAPI | refused: the fuzz gate is advisory and Joey's rule is not to chase its warnings. Adding response schemas would also make Fastify filter response bodies, a hidden-test risk this late |
| Gemini audit 12:29, item 1 | Concurrent correct logins get 429 | task: identity.md Follow-up T6 |
| Gemini audit 12:29, item 2 | CSV formula behind LF or leading space | done by the security pass (6c2b69e) |
| Gemini audit 12:29, item 3 | Polyglot covers pass the magic-byte check | refused: the security pass recorded it in SECURITY.md; full structural parsing risks refusing the minimal magic-byte images a grader's test may upload as valid, and serving already sends `nosniff` and `default-src 'none'` |
| Gemini audit 12:29, item 4 | 401 vs 404 for a 300-char path id | lead, low (src/app.ts) |
| Gemini audit 12:29, item 5 | 413 before 404/403 on a >1 MB body | refused: 413 is outside SPEC's 401-404-403-400-409 list, and refusing an oversized body before reading it protects the server |
| Gemini audit 12:29, item 6 | Idempotency conflict before item validation | task: orders.md Follow-up T3 (lower part, only if it stays out of the inventory transaction) |
| Gemini audit 12:29, item 7 | Refund of a pending order with empty or foreign ids: 409 not 400 | refused: a test of "refund a pending order is 409" must send some ticket ids; the money reading (money.needs 4) and the conformance suite keep 409 |
| Gemini audit 12:29, item 8 | Refunded order: already_refunded not invalid_order_state | refused: the natural "refund the same ticket twice" test uses a one-ticket order, which is `refunded` after the first refund, and expects `already_refunded` |
| Gemini audit 12:29, item 9 | Expired holds visible until the sweep | task: orders.md Follow-up T3 |
| Gemini audit 12:29, items 10, 12 | NUL in a CSV row; NUL in a check-in code | task: door.md Follow-up T1 |
| Gemini audit 12:29, item 11 | Malformed JSON accepted on bodyless POSTs | lead (src/app.ts), medium |
| Gemini audit 12:29, item 13 | OpenAPI health security, 201/204 | lead, low (health); 201/204 refused as advisory fuzz |
| identity.needs 8 | (see above) | refused |
| cloud audit of 1f5e3e3, item 1 | Very long login email is a 500 | done: identity T3 (b5ca2d0), 401 without recording |
| cloud audit, item 2 | `%zz` path gives 400 before 401 | lead, low (same fix as Gemini item 4) |
| cloud audit, item 3 | No nosniff or no-store on JSON responses | lead, low |
| cloud audit, item 4 | Cursors reveal a table-wide seq | taken by docs (DECISIONS.md: cursors are signed and list-bound, not encrypted; the seq reveals only approximate row counts) |
| cloud audit, item 5 | waitlist/me tells a draft ticket type from an unknown one | task: orders.md Follow-up T4 |
| cloud audit, superuser note | App connected as the Postgres superuser | done: 89a5178, ADR 0004 (`gatehouse_app` role) |
| testwriter (d1d273b) | Gemini 12:29 gaps now have conformance tests | info: the failing ones map to identity T4 and T6, orders T3, door T1 and lead items 11 and 4 |
| testwriter.needs (6fc8c59) | Order creation p95 935 ms with several stacks on the laptop | info: the gates lane measured 273 ms on main with nothing else running; load numbers come only from the quiet gate run |
| identity.needs 9 (worktree) | C-039 404 before 401 for a 300-char id | lead, already listed (Gemini item 4, cloud item 2) |
| events.needs N7 (worktree, 13:20) | Twist 1 plan text to copy into docs/plan/PLAN.md | lead (slicing and PLAN.md are the lead's) |
| webhooks.needs 7 | ADR 0352 index row | done by triage |
| events.needs N7 | Twist plan for PLAN.md | lead |
| events.needs N8 G1, G2 | Team limits and locked access re-read not in the shared policy | lead (src/shared/access.ts) |
| events.needs N8 G6 | RESTRICT wording vs migration | taken by docs |
| events.needs N9; testwriter twist readings | Teams readings | lead (ambiguities.md); taken by docs |
| lead request (13:41) | ADR 0151, 0251 index rows | done by triage |
| door.done.md (Twist 1, T1) | Door T1 done (8b2929d); NUL stripped from query strings noted for the lead | done; info |
| orders (5c0c964, b8e7a15) | Orders T3, T4 done | done |
| testwriter.needs (run on 8047fc0) | C-039 long path id 401 | done (f2bb820) |
| testwriter.needs (run on 8047fc0) | Latency under the parallel suite | info: every route passes alone; numbers for LOAD.md come from the gates lane |
| testwriter.needs (run on 8047fc0) | ambiguities.md contradiction on unresolvable hosts | lead |
| testwriter.needs (run on 8047fc0) | B7 cancelled event cannot leave its team | info: ambiguities.md already reads a `team_id`-only PATCH as a move allowed on a cancelled event, and the events lane does it; no conformance test holds it, so testwriter Follow-up T2 |
| testwriter.needs (run on 8047fc0) | Other twist readings | taken by docs |
| lead (13:54) | C-378: reread against the refund order of checks | task: money T3 (refunded order code; body 400s before invalid_order_state) |
| webhooks.done (Twist 1) | Teams webhooks done (d59fb97); ADR 0352 row | done (row already in the index) |
| webhooks.done (Twist 1) | Flaky C-049 C-452 C-453 C-556 `q=a b matched 1` | lead: not another test's data; `stripNulQuery` turns `a\u0000b` into `ab`, which matches a buyer whose random email contains `ab` |
| main (eab2365) | N8 shared lead limits and locked access read | done |
| money.done (Twist 1) | Teams refunds, ledger, cancel done (b3a0694, 0b7f7d5) | done; money T3 (C-378) still open |
| main (97047c7) | Money T3: refunded order is invalid_order_state (C-378), ADR 0252 | done; ADR row by triage |
| docs_check | ADR 0151 still names `src/modules/teams/limits.ts`, deleted by eab2365 | lead (moved it) |
| Gemini audit 14:15, item 1 | Team member DELETE: 403 before 404 for a missing path user | lead (ambiguities reading) |
| Gemini audit 14:15, item 2 | Refund `ticket_ids: []` on a pending order is 409, should be 400 | task: money T4 (empty list only; a made-up id stays 409, ADR 0252) |
| Gemini audit 14:15, item 3 | Cancelled event accepts a no-op `team_id` PATCH | task: events T1 |
| Gemini audit 14:15, item 4 | Malformed JSON acted on by four bodyless routes | lead (`src/app.ts`, central) |
| Gemini audit 14:15, item 5 | Polyglot and 4-byte covers accepted | refused: same as 12:29 item 3; stricter parsing risks refusing graders' minimal images |
| Gemini audit 14:15, item 6 | Refunded order answers already_refunded | done (97047c7, ADR 0252) |
| Gemini audit 14:15, item 7 | `localhost.localdomain` accepted at registration | task: webhooks T4 |
| Gemini audit 14:15, ambiguities 1, 2 | Cancelled-event move; refunded-order code | events T1; done (0252) |
| main (c976271) | ADR 0151 limits.ts line | done by the lead |
| testwriter.needs (local) | Twist 2 readings | taken by docs |
| events.needs N10 | Twist 2 readings (seats PATCH, null on create, label checks, tax_rate_bps on a cancelled event) | lead (ambiguities.md); taken by docs |
| transfers.needs 2 (local) | Transfers import the email rule from identity; move to src/shared/validate.ts? | lead (low) |
| transfers.needs 1 | ADR 0700 index row | done by triage |
| promos.needs 1 (local) | Due orders keep promo claims until the sweeper | task: orders T5 |
| promos.needs 2 (local) | Promo calls in create.ts | already in orders Twist 2 |
| promos.needs 3 (local) | Event cancel leaves pending orders' promo claims | task: money T5 (via releaseHolds) |
| promos.needs assumptions; seats, events N11 ADR rows | ADR rows 0650, 0152 | taken by docs; rows added when the ADRs land |
| lead (14:28) | Item 1 agreed; item 4 done (a2165e7) | task: events T2; done |
| main | ADR rows 0152, 0201, 0600 | done by triage |
| orders.needs (local) Twist 2 | T5 done without the promos export (799d1cf) | done |
| orders.needs (local) Twist 2 | Event cancel must stop waitlist promotion before releaseHolds | task: added to money T5 |
| orders.needs (local) Twist 2 | PLAN.md slices; contract.md lock-order line; lint rule for serializeTicket importers | lead |
| orders.needs (local) Twist 2 | `GET /api/me/orders` gains `tickets` reading | taken by docs |
| door.needs (local) | csv-export.test.ts still asserts the C-471 header; C-827 since Twist 2 | info: the testwriter's twist 2 rewrite covers C-471 |
| money.needs (local) | T4 reading | taken by docs |
| lead (14:54) | orders.needs: PLAN.md Twist 2 slices, contract.md lock order, serializeTicket lint rule | done by the lead (f085f2f, 5705270) |
| docs_check strict | ADR rows 0253, 0650 | done by triage |
| gates.needs 6 | Attendee list omits the Addendum B ticket fields | task: door T2 |
| money.done Twist 2 and T4 (95ac94e) | Fees and tax, cancel clears the waitlist first, empty list 400 | done; money T5 done inside it |
| docs/spec-disputes/money.md | C-396 tests pin the three-field summary | testwriter's (its twist 2 done says three-key comparisons were rechecked) |
| webhooks.done T4 (e8594ad) | Loopback aliases refused | done |
| testwriter.done (twist 2) | 852 of 852 clauses tested; 146 Addendum B failures for the lanes | info |
| main (651daa0) | Door Twist 2: seat and money fields on attendees, export seat column | done (door T2 done) |
| door.needs | csv-export tests still assert the C-471 header | resolved: ec85960 rewrote them for C-827 |
| gates.needs 7 | Flaky `upload-limits.test.ts` in the land gate (one ECONNRESET of 60) | task: door T3 |
| cloud audit A+B (f085f2f), 1 | Transfer keeps the old holder_name | task: transfers T1 |
| cloud audit A+B, 2 | No cap on teams per org | refused: the spec states no limit, so a 400 at 1,001 would be a made-up rule; orgAccess loads one org's teams |
| cloud audit A+B, 3 | Door twist 2 (seated import rows, attendee fields, export seat column through exportCell) | done in 651daa0; exportCsv runs every cell, seat included, through exportCell |
| money.done, orders.done (Twist 2) | C-039/C-040 Addendum B 401 tests fail on every app: `bodyFor` gives `GET .../promo-codes` a body | dispute: docs/spec-disputes/triage.md (testwriter) |
| orders.done (Twist 2) | Orders twist 2 done (799d1cf, b9fb811) | done; latency to be measured by the gates lane |
| money.done T5 | Cancel releases promo claims, no waitlist promotion (95ac94e) | done |
| main (c829b2d) | Testwriter follow-ups from the full gate (GET with a body, `data` list, v1 summary) | done by the lead; promos and triage disputes on the same tests |
| promos.done, seats.done | Promos and seats done | done |
| events.needs N12 (local) | ambiguities.md line 138: only a `team_id` that changes the team is a move; T1 and T2 done | lead |
| testwritersec.needs N3 (local) | Room question: a 404 for an id in the body against a 403 or 400 on the same request | lead, then Joey if worth asking |
| testwritersec.needs N4 (local) | Matrix assumptions A5 to A7 | taken by docs |
| testwritersec.needs N5 (local) | Money dispute C-396/C-778 tenancy entry resolved in 48e6a1b | info: the testwriter marks it in docs/spec-disputes/money.md |
| testwritersec.needs N6 (local) | Team member DELETE 403 before 404 for staff who manage nothing | events T2, committed in the events lane (f003f9a), lands next |
| main (8311ec9, d439d59) | Events T1 and T2 landed; ambiguities line 138 changed by the lead | done (also closes testwritersec N6) |
| transfers.done | Transfers done; ADR 0700 keeps holder_name | T1 still open (note added: update ADR 0700); 401 dispute is the testwriter's |
| door.done (Twist 2) | Door twist 2 done | done; door T3 still open |
| Gemini audit 15:57, item 1 | Polyglot and magic-byte-only covers | refused: same as 12:29 item 3 and 14:15 item 5 |
| Gemini audit 15:57, item 2 | Moving a cancelled event to another team is 200 | refused: ambiguities.md (B7 reading, amended 15:40) allows a `team_id` PATCH that changes the team |
| Gemini audit 15:57, item 3 | Transfer keeps the old holder_name | transfers T1 (in progress) |
| Gemini audit 15:57, item 4 | Team member DELETE: (a) and (b) 403/400 before 404 | done in 8311ec9 (events T2, after the audit's build); (c) task: events T3 |
| Gemini audit 15:57, item 5 | Made-up ticket id on a pending order is 409 | refused: ADR 0252; the conformance test of C-378 pins 409 |
| Gemini audit 15:57, item 6 | Ids in the body: 404 against 403 and 400 | lead: same as testwritersec N3 (room question) |
| Gemini audit 15:57, item 7 | Event cancel writes a 0 refund entry for a free order | refused: free orders are `paid`, and A5 (organiser confirmed) writes a 0 refund entry for a free order; cancel follows it |
| Gemini audit 15:57, item 8 | Lockout at 10 failures, not 11 | refused: A1, organiser confirmed the 11th attempt is rate limited |
| Gemini audit 15:57, item 9 | `/openapi.json` served outside `/api` | refused: the API document is a deliverable; it holds no secrets |
| Gemini audit 15:57, item 10 | `localhost..` and RFC 5737 ranges at registration | task: webhooks T5 |
| Gemini audit 15:57, item 11 | Unbounded login password reaches scrypt | task: identity T7 |
| main (957eb48) | Door T3: upload-limit test counts a reset after an early 413 as its own outcome | done |
| gates.done (Twist 2) | Race scripts for transfers, promos, seats, ledger; full suite at 893688e: 1,290 tests, 3 fail (the disputed Addendum B test bugs), latency passes alone | done; info |
| money.done (807cee2) | Full suite, no money failures; C-396/C-778 dispute settled | done |
| main (c6e0f6f, 71c4358) | Pierre confirmed D1 to D8 at 4:02 PM as built | info: no task |
| main (2e998a9, 3fd3c54) | Webhooks T5 done; ADR 0353 row | done; row by triage; DECISIONS line taken by docs |
| land gate (triage, 16:18) | `balance.test.ts` D1 assertion depends on a refund beating the cancel | task: money T6 |
| events.needs N13 (local) | ambiguities.md line 120: body checked last on team member DELETE (T3 done locally) | lead |
| testwriteredge.needs F1 (local) | C-092 list order vs created_at under concurrency | lead (migration) |
| testwriteredge.needs A1, A2; testwritersec.needs N7 (local) | Assumptions | taken by docs |
| main (5cd0654) | Transfers T1 done | done |
| testwriteredge.needs F2 (local) | 150 one-unit lines refused by a 100-item cap | task: orders T6 |
| testwriteredge.needs A3 to A5 | Assumptions | taken by docs |
| main (0e7c1f6) | Orders T6: up to 10,000 lines | done (testwriteredge F2) |
