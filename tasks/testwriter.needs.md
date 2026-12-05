# testwriter: requests to the lead

1. **Gate conformance env** (`gates/gate.sh`, lead/gates-owned). The conformance step runs with `env -i`, so the suite sees no `WEBHOOK_ALLOWED_HOSTS` and the boot holds orders for the default 600 s. Webhook delivery tests skip unless the suite's own environment names the receiver host in `WEBHOOK_ALLOWED_HOSTS` (the same value the stack was started with), and expiry tests skip when the hold is over 30 s. Request: run the conformance step a second time against a boot started with `WEBHOOK_ALLOWED_HOSTS=localhost,host.docker.internal ORDER_HOLD_SECONDS=5 WEBHOOK_RETRY_BASE_SECONDS=1` and pass `WEBHOOK_ALLOWED_HOSTS` through to the suite, so these tests run instead of skipping.
2. **Opt-in restart tests.** `tests/conformance/expiry/restart.test.ts` (data persists across restart, delivery exactly once across a restart, ready within 60 s) restarts the app container, which would break tests running in parallel. It runs only with `CONFORMANCE_RESTART=1`; run it alone: `CONFORMANCE_RESTART=1 node --test tests/conformance/expiry/restart.test.ts`.
3. **Docker-backed checks.** Tests for "never store or log the card number", "slow salted hash" and "no secrets in logs" read `docker compose logs app` and a `pg_dump --data-only` of the stack that publishes the base URL's port (found with `docker ps --filter publish=<port>`). They skip when the docker CLI or that stack is not reachable.

## Readings the suite assumes (spec silent or untestable as written; ask in the room if worth it)

- **Token lifetime 24 h (C-041, C-187, C-188).** No black-box test can wait 24 hours. The suite asserts it only when the token is a decodable JWT (`exp - iat` = 86400 s); otherwise the test skips with that reason.
- **"Remembered for at least 24 hours" (C-331).** Asserted as "a replay seconds later still replays"; the full 24 h cannot be waited out.
- **Webhook delivery-time address block (C-531).** Needs a hostname whose DNS answer changes between registration and delivery; not testable black-box without DNS control. The suite proves the registration-time block and delivery to allowed hosts only.
