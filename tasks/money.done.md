# money: done

Landed on main: `b3e5ab5` (refunds, ledger, event cancellation), `76b06e2` (ADR 0250, needs), `3982b68` (balance and waitlist tests through the real order and payment routes).

## Acceptance
- Conformance: all 89 tests naming a Refunds, Ledger, refund idempotency, event-cancel or refund/ledger/cancel permission clause pass against this worktree's stack (`npm run test:conformance:fast`, started with `WEBHOOK_ALLOWED_HOSTS=host.docker.internal` so the webhook cases run instead of skipping), at main `3982b68`.
- `make verify` green on every land.
- `tests/db/money/balance.test.ts`: concurrent payments (real `POST /orders` + `/pay`) and refunds on one org end with `gross - refunded = net`, gross equal to every order ever paid, refunded equal to every ticket voided by a refund, each refund's amount equal to its tickets, and `issued` equal to the live tickets; a cancellation racing refunds and payments leaves net 0 and no live orders.

## Stubbed or local
- `tests/db/money/fixtures.ts` has `buildPaidOrder` / `buildPendingOrder` (no shared builder exists; asked in `tasks/money.needs.md`).
- `idempotencyKey()` is local to `src/modules/money/rules.ts` (a shared one is asked for).

## Seen while running the full suite, not in this lane
- C-555 (events PATCH accepts a non-object body), C-557 (check-in with a 100 kB code answers 400, test wants 404), C-536/C-546 (order creation p95 over 500 ms), C-047 (a 1.1 MB JSON body resets the connection on some route; the money routes answer 413 to the same request).
