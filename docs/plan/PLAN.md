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

## Twist 1 (Addendum A, teams)

Regenerated after Addendum A. Every new clause is failing until the teams routes exist, because the suite builds its trees through them. Slices are vertical (route, policy call, store, database test), ordered by clauses turned green.

1. **Teams module: tree and membership routes** (`src/modules/teams/`). The seven team routes, depth and cycle checks, subtree depth rewrite on move, delete rules, lead management limits, all under the org row lock. Turns green directly: C-572 to C-586, C-596, C-621 to C-637, C-658 to C-667. It unblocks every clause the suite sets up through teams (all the ones below).
2. **Events on the policy, with `team_id`** (`src/modules/events/`). `orgAccess` and `requireVisibleEvent` on every org event route, the list filter in the query, `team_id` on create and update with the create and move rules. Turns green: C-587 to C-595, C-597 to C-601, C-607 to C-609, C-615, C-618, C-638 to C-647, C-668, C-669.
3. **Other lanes' call sites** (their tasks' "Update (lead, 13:17)"), green once slice 1 is on main: door C-611 to C-614, C-670; orders C-610, C-616, C-619, C-620, C-673, C-675, C-676; money C-602, C-605, C-606, C-617, C-648 to C-650, C-671, C-677 to C-679; webhooks C-604, C-651 to C-657, C-672, C-680 to C-683; identity C-633 (cascade is in the schema), C-674.

## Twist 2 (Addendum B: promo codes, fees and tax, reserved seats, transfers)

Contract first (lead): migration 003, the eight error codes, `ticket.transferred`, every new field in `src/shared/serialize.ts`, and the per-ticket pricing function in `src/shared/pricing.ts` (ADR 0006). Then these lanes at once, each with its own `tasks/<lane>.md`:

| Lane | Slice, in order | Addendum B section |
|---|---|---|
| orders (main builder) | 1. the order body (`promo_code`, seated lines) priced per ticket; 2. promo redemption and seat holds claimed in the order's transaction, released on every pending-order death; 3. the idempotency hash with the code and sorted seats; 4. free only at `total_cents` 0; 5. codes shown only to the current holder in order reads | 1, 2, 3, 4 |
| promos | 1. create, list and edit routes; 2. the redemption seam (`findUsablePromo`, `claimRedemption`, release), race-safe on the counter CHECK and the per-user row | 1 |
| money | 1. refunds pay price paid plus tax, event cancel adds the fee, `refunded_cents` per ticket; 2. ledger summary `fees_cents` and `tax_cents` | 2 |
| seats | 1. seat rows and the public seat map; 2. all-or-nothing holds in one conditional UPDATE, freed seats to the head of the waitlist | 3 |
| events | `fee_cents`, `tax_rate_bps`, seated ticket type creation and its PATCH limits | 2, 3 |
| transfers | 1. holder-only `GET` and `POST .../transfer` in one conditional UPDATE with a new code; 2. `ticket.transferred` in the same transaction | 4 |
| door | seat in check-in, attendees and export; seated CSV rows are row errors | 3, 4 |
| gates | race scripts: promo redemptions, overlapping seats, transfers, the ledger with fees and tax | all |
| testwriter, testwritersec | every new clause; the code-visibility and promo-route team matrices | all |

Lock order in one transaction: event row, ticket type rows by id, promo row, seat rows by `lower(label)` (docs/spec/contract.md, ADR 0201).

## Pause at 4:50 PM ET (Mac offline) and how to resume
Every lane was stopped once the lands it had queued were in. Each worktree under ../gatehouse-wt/ keeps its uncommitted work. To resume, relaunch each lane with `scripts/lane.sh <lane> --bg` (the testwriters: `--prompt testwriter-twist|testwriter-tenancy|testwriter --role testwriter`). Each lane rereads its task file and done file.
- money T4: C-402 ledger exactness under concurrent buying and refunding. The worktree has uncommitted ledger.ts and ledger.test.ts changes.
- webhooks T6: C-515, where non-2xx, a redirect, or a stall past 5 s each count as a failed attempt.
- events T3 and identity T7 (the Gemini audit at 15:57): check each done file; relaunch if a task is not marked done.
- testwriter T2: an owner moves a cancelled event off its team (C-663, C-259, with the amended reading); a PATCH that resends the current team_id alone is 409.
- testwriteredge: the edge sweep in tasks/testwriteredge.md. Its findings go to tasks/testwriteredge.needs.md (F1 is fixed at 8561ecd).
- testwritersec T2: cross-tenant 404s and the Teams role-by-route matrix.
- Lead: move the duplicated pathId (5 modules), idOf and refuseCancelled into src/shared as one structural commit, once the lanes are quiet.
- Freeze, by 6:30 PM: copy ../holdout into tests/holdout, run the docs pass, `make freeze`, render the transcripts, boot from a fresh clone, push.
