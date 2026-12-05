# Lane: logsafety

- Goal: a database test that proves no secret reaches the app's logs, as SPEC.md "No secrets (passwords, tokens, webhook secrets, card numbers) appear in logs or API responses where they don't belong" requires.
- Owns: `tests/db/security/`
- Reads: docs/spec/SPEC.md (Non-functional requirements; Orders and payments; Webhooks), src/app.ts (logger options, error handler), tests/db/helpers.ts, src/shared/builders.ts.
- Acceptance: `tests/db/security/logs.test.ts` builds the app with its logger writing to a stream the test captures, at the most verbose level the app supports, then: registers a user with a distinctive password, logs in (bad password once, then good), calls an authenticated route with the token, creates an org, event and ticket type, orders and pays with the full card `4242424242424242`, pays another order with `4000000000000002` (declined), and creates a webhook. It also sends one request that makes the error handler log (for example a malformed JSON body carrying a password field). It asserts that none of the password, the token, either full card number or the webhook secret appears anywhere in the captured output, and that the captured output is not empty. `make verify` green.
- Out of scope: app code. If the test finds a leak, land the failing test marked `todo` with the leak named, and write the fix request to `tasks/logsafety.needs.md` naming the file that logs it (src/app.ts is the lead's; a module belongs to its lane).
- Notes:
  - Routes come only from main: if pay or webhook routes are not on main yet, land the parts that exist and add the rest when they land (a background fetch loop, PARALLEL.md "Waiting").
  - Test data through the shared builders and the public routes, never rows written by hand.
- ADR: 0500-0509
