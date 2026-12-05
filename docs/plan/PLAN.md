# Build plan

Slices by lane, highest score value first. Each lane owns disjoint paths (`tasks/<lane>.md`) and lands through `scripts/land.sh`. Clause ids are in `docs/spec/clauses.json`, grouped there by SPEC.md section.

| Lane | Slice, in order | SPEC.md sections |
|---|---|---|
| orders | 1. order creation with locked counters and idempotency (oversell race first); 2. pay, cancel, expiry sweeper; 3. reads (`/orders/{id}`, `/me/orders`, `/me/tickets`, org orders); 4. waitlist join/leave/position and promotion through `releaseUnits` | API: orders and payments; Waitlist |
| money | 1. refunds (all-or-nothing, idempotent) and ledger with summary; 2. event cancellation cascade | Refunds; Ledger; Cancelling an event |
| identity | 1. register, login, logout, me, lockout; 2. orgs; 3. members and the last-owner race | API: auth, orgs and members |
| events | 1. event create/patch with DST-correct times; 2. ticket types, publish rules; 3. public list and detail | API: events and ticket types |
| door | 1. check-in race; 2. attendees and search; 3. CSV export (formula-safe) and import; 4. covers | API: check-in, attendees, CSV and cover images |
| webhooks | 1. SSRF-safe registration; 2. outbox worker with signing and retries; 3. deliveries list | Webhooks |
| gates | race scripts for every concurrency rule, then the p95 load on the seeded dataset | Non-functional requirements |
| testwriter | every clause once, then errors and boundaries, then load and security folders | all |

Never-practised areas, each with a race or boundary test in its first slice: the oversell race (orders), DST local times (events), waitlist auto-promotion (orders), CSV import and formula-safe export (door), webhook SSRF with `WEBHOOK_ALLOWED_HOSTS` (webhooks), p95 on the seeded dataset (gates).

Cross-lane seams, fixed by the contract: `src/modules/orders/inventory.ts` `releaseUnits` (orders implements, money calls); `src/shared/outbox.ts` `enqueueWebhookEvent` (every lane calls inside its transaction, webhooks delivers); `src/shared/serialize.ts` (every response shape).
