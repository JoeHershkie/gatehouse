# money: requests to the lead

1. **Resolved (no action).** Order creation, waitlist join and CSV import now take `FOR SHARE` on the event row before their ticket type locks, so they wait for a cancellation and then see `cancelled`. That matches the cancellation lock order (event, orders, ticket types).
2. **Shared builders (contract).** PARALLEL.md asks for test data from `src/shared/builders.ts`. There is no builder for a paid or pending order. I wrote local ones in `tests/db/money/fixtures.ts` (`buildPaidOrder`, `buildPendingOrder`) that write rows the way payment and order creation do. If you add `buildPaidOrder`/`buildPendingOrder` to the shared builders, I will switch to them.
3. **Shared Idempotency-Key validation (contract).** Orders and refunds both need "1 to 255 printable ASCII characters, else 400". Mine is `idempotencyKey()` in `src/modules/money/rules.ts`; a shared one in `src/shared/` would keep the two routes identical.
4. **Ambiguity readings to record (docs/spec/ambiguities.md, lead or intake only).** Literal-test-author readings I built to:
   - Refund of a `pending`, `cancelled` or `expired` order is 409 `invalid_order_state` whatever `ticket_ids` holds (even an empty list or ids of other orders), because such orders have no tickets and a test of C-378 must send some ids. This puts that 409 ahead of the C-385 400.
   - Refund naming tickets of a fully `refunded` order is 409 `already_refunded` (C-386), not `invalid_order_state`: every ticket is void.
   - Repeated ids in `ticket_ids` are counted once; `ticket_ids` in the response is the de-duplicated list in request order. An empty list on a refundable order is 400.
   - Several failing tickets: 400 for any ticket outside the order wins; otherwise the first failing ticket in request order decides between `already_refunded` and `ticket_checked_in`.
   - Cancelling an event moves a pending order whose hold already lapsed to `expired`, others to `cancelled`.
