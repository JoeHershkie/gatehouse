# 0520. Log safety is tested on the real server process, at trace level

## Status
Accepted, 2026-12-05. Trigger: initial spec.

## Context
SPEC.md: "No secrets (passwords, tokens, webhook secrets, card numbers) appear in logs or API responses where they don't belong", and for payments "Never store or log the full card number." The app logs in three places: Fastify's pino logger in `src/app.ts` (request lines and the error handler's `unhandled error` line), and two workers that write JSON lines to stderr directly (`src/modules/webhooks/worker.ts`, `src/modules/orders/expiry.ts`). `buildApp` takes no log destination, and pino writes to file descriptor 1 without going through `process.stdout.write`, so an in-process test cannot capture the output without patching Node internals.

## Decision
- `tests/db/security/logs.test.ts` starts `src/server.ts` as a child process with `LOG_LEVEL=trace` (the most verbose pino level), `PORT=0`, the throwaway database from `scripts/with-db.sh`, and `WEBHOOK_ALLOWED_HOSTS=127.0.0.1`. It keeps everything the process writes to stdout and stderr, from boot to shutdown, so the workers' output is checked as well as the request logger's.
- It drives the flow over HTTP with fetch: register, a wrong-password login, a good login, `GET /api/me`, org, event, ticket type, publish, a webhook pointed at a receiver in the test, an order paid with `4242424242424242`, an order declined with `4000000000000002` and then refused with an invalid card, a malformed JSON login body carrying a password, a login with an oversized email that reaches the error handler, logout, and a call with the revoked token. It waits for the signed `order.paid` delivery, so the worker has used the secret before the logs are read.
- After the process stops, it asserts the output is not empty and that none of the four passwords, the two tokens, the three card numbers or the webhook secret appears anywhere in it, as a plain substring. Each secret class is its own test, so a leak names itself.
- Every value comes from public routes, not builders, because the secrets are the values the routes return.

## Alternatives rejected
- An in-process `buildApp` with a stream: needs a logger-destination seam in `src/app.ts` (lead-owned) and would miss the workers' stderr lines.
- Patching `fs.writeSync` or `process.stdout.write`: fragile, and silently captures nothing if pino changes how it writes.

## Consequences
The test proves what production prints, including key-based redaction (`*.password`, `*.card_number`). Checked by mutation: logging the raw body and response as strings at trace level fails every secret test, and logging the `Authorization` header fails the token test. The error-handler request currently returns 500 because of an identity bug (index row size on `login_failures`, reported in `tasks/logsafety.needs.md`). Once that is fixed, no public request reaches the error handler's log line, and the test still sends it.

## Held by
`tests/db/security/logs.test.ts`.
