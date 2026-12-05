# testwriter: requests to the lead

1. **(Done by gates, 4c23e7f: second boot with the graders' variables.) Gate conformance env** (`gates/gate.sh`). The conformance step runs with `env -i`, so the suite sees no `WEBHOOK_ALLOWED_HOSTS` and the boot holds orders for the default 600 s. Webhook delivery tests skip unless the suite's own environment names the receiver host in `WEBHOOK_ALLOWED_HOSTS` (the same value the stack was started with), and expiry tests skip when the hold is over 30 s. Request: run the conformance step a second time against a boot started with `WEBHOOK_ALLOWED_HOSTS=localhost,host.docker.internal ORDER_HOLD_SECONDS=5 WEBHOOK_RETRY_BASE_SECONDS=1`, and pass `WEBHOOK_ALLOWED_HOSTS` through to the suite, so these tests run instead of skipping.
2. **Opt-in restart tests.** `tests/conformance/expiry/restart.test.ts` (data persists across restart, delivery exactly once across a restart, ready within 60 s) restarts the app container, which would break tests running in parallel. It runs only with `CONFORMANCE_RESTART=1`, alone: `CONFORMANCE_RESTART=1 node --test tests/conformance/expiry/restart.test.ts`.
3. **Docker-backed checks.** Tests for "never store or log the card number", "slow salted hash" and "no secrets in logs" read `docker compose logs app` and a `pg_dump --data-only` of the stack that publishes the base URL's port (found with `docker ps --filter publish=<port>`). They skip when the docker CLI or that stack is not reachable.
4. **One line per failure on the console** (`package.json`). `tests/conformance/lib/reporter.ts` prints `FAIL <title with clause ids> | <request and difference>` per failure plus a count line. Request: in `test:conformance` and `test:conformance:fast`, replace `--test-reporter=dot --test-reporter-destination=stdout` with `--test-reporter=./tests/conformance/lib/reporter.ts --test-reporter-destination=stdout` (the JUnit reporter stays).
5. **C-553 scan and gate fixtures.** The no-hardcoded-credentials test skips `gates/`, because `gates/auth.sh` and `gates/auth.sh.example` hold passwords for users the gate creates for itself. An outside secret scanner may still flag them; consider generating them at run time.
6. **(Done: docs/audit/ and the holdout placeholder exist; the C-007 to C-009 test passes.) HARNESS.md names paths that do not exist yet** (`docs/audit`, `docs/audit/holdout.md`, `tests/holdout`), so the "include those files" test (C-007 to C-009) stays red until the freeze copies them in.

## App findings from the suite (latest run: main at dc37fbf, full suite 624/626, 3 skipped by design)

- **Staff get 403 for a missing target on owner-only routes** (C-052, C-132, C-143). The role-first change is still on main: `POST /api/orgs/{orgId}/events/{unknown}/cancel` and `DELETE /api/orgs/{orgId}/webhooks/{unknown}` as staff return 403. The corrected reading in ambiguities.md says 404. Triage pass 7 gave webhooks, money and identity the undo tasks. Tests: `runtime.test.ts` "C-052 C-143 staff on an owner-only action ..." and `orgs-members.test.ts` "C-132 staff managing webhooks get 403".

- **Oversized JSON bodies reset the connection** (app shell, C-047/C-082). A 1.1 MB JSON body gets `413` with `connection: close` before the server reads the upload; about 1 request in 4 the client sees `SocketError: other side closed` instead of the 413 (login, `POST /api/orgs`, members). The door lane drained multipart uploads in 3f05572; JSON bodies still need the same. Test: `security/malformed.test.ts` "a JSON body over 1 MB is 413 ...".
- **Order creation p95 1.7 s under 50 clients** (C-536/C-546; was 4.6 s at bb59f93) on the spec's dataset, all clients ordering one ticket type. Test: `load/latency.test.ts`. Measured on a laptop running several stacks.
- **Mutual demotion race** (C-207). The identity lane's own `tests/db/identity/orgs.test.ts` failed once in the land gate with `[200, 'forbidden']` instead of `[200, 'last_owner']` (round 8), so the land gate is flaky and the conformance `load/members.test.ts` can fail the same way.

## Readings the suite assumes (spec silent or untestable as written; for docs/spec/ambiguities.md and the organisers)

- **Token lifetime 24 h (C-041, C-187, C-188).** No black-box test can wait 24 hours. Asserted only when the token is a decodable JWT (`exp - iat` = 86400 s); otherwise the test skips with that reason.
- **Keys remembered 24 h (C-331).** Asserted as "a replay seconds later still replays".
- **Webhook delivery-time address block (C-531).** Needs DNS that changes between registration and delivery; not testable black-box. The suite proves the registration-time block and delivery to allowed hosts.
- **Two owners demoting each other at once (C-207).** The suite expects exactly one 200 and the other 409 `last_owner`, as the clause says, not 403 (the loser was an owner when it asked). For two owners removing each other at once it also accepts 404 for the loser.
- **Password length (C-178, C-179)** counts characters, not bytes; a 1,024-character password is compared in full (no 72-byte truncation).
- **Rate limit (C-190, C-193).** Unknown emails are limited the same way; case variants of one email count together.
- **Events in the past** can be created and published (needed for "after the event has started" and "already started" tests).
- **`sales_start`/`sales_end` sent as `null`** mean no bound, like omitting them.
- **Changing an event's `timezone`** keeps the local wall-clock times and recomputes UTC, so a change that makes a stored local time nonexistent is 400 `invalid_local_time`.
- **Public `GET /api/events/{id}` of a draft** is 404 even with the owner's token.
- **Refunding a `pending` or `cancelled` order** with any ticket id is 409 `invalid_order_state` (the order state is checked before the ticket list), although 400-before-409 could suggest 400.
- **Refunding an already `refunded` order's tickets** is 409 with `invalid_order_state` or `already_refunded`.
- **Ticket code randomness (C-360)** is estimated from the code's length and alphabet: hex counts 4 bits per character, so a UUID-shaped code (122 random bits) fails.
- **Card values:** any string other than the two test cards is 400 `invalid_card`; a non-string `card_number` is 400 with any code.
- **Non-JSON content type on a JSON route** is 400 `validation_error` (contract.md), not 415.
- **Check-in with an empty `code`** is 400 or 404.
- **A CSV row with a missing column** is a row error, not a whole-file 400; a header-only file is 200 `{imported: 0, errors: []}`.
- **Cover of a published event with no cover** is 404.
- **Webhook `id` (C-505)** is one id per triggering action, reused on retries; whether two webhooks share it is not asserted.
