# Decision log

One record per decision that a reviewer would otherwise have to guess at. Written at the moment the decision is made, by the session that made it.

Read these five first: [0002](0002-lead-inventory-counters.md) (why overselling cannot happen), [0200](0200-orders-locking-idempotency-expiry.md) (the order hot path, idempotency and expiry), [0003](0003-lead-default-deny-and-precedence.md) (default-deny routing and the error order), [0005](0005-lead-teams-access-policy.md) (the one access policy) and [0350](0350-webhooks-delivery-and-ssrf.md) (webhook delivery and SSRF).

One table per lane, kept by the lead. Lead records use 0001-0099; each lane uses the range on the `ADR:` line of its task file.

## lead

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0001](0001-lead-stack.md) | TypeScript on Node 24, Fastify 5, Postgres 18, plain SQL | initial spec | `tests/db/schema.test.ts` |
| [0002](0002-lead-inventory-counters.md) | Inventory as locked counters with a CHECK constraint | initial spec | `ticket_types_no_oversell` |
| [0003](0003-lead-default-deny-and-precedence.md) | Default-deny routing, validation after access checks | initial spec | `tests/db/app.test.ts` |
| [0004](0004-lead-least-privilege-runtime.md) | Restricted database role for the app; image without npm; read-only containers with no capabilities | security pass | `tests/db/privileges.test.ts`, `gates/gate.sh image` |
| [0005](0005-lead-teams-access-policy.md) | Teams: one access policy module, stored team depth, lead webhook fan-out in the outbox query | twist 1 | `tests/db/teams-contract.test.ts` |
| [0006](0006-lead-money-and-ledger-identity.md) | Money per ticket: one pure pricing function, values stored at order time, and the ledger identity | twist 2 | `tests/unit/pricing.test.ts`, `orders_money_identity`, `tickets_refund_bounded` |

## identity

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0100](0100-identity-passwords-and-lockout.md) | scrypt passwords and a database-held login lockout with reserved attempts | initial spec | `tests/db/identity/auth.test.ts` |
| [0101](0101-identity-last-owner.md) | Last-owner rule: authorise on arrival, decide under a lock on the org row | initial spec | `tests/db/identity/orgs.test.ts` |

## events

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0150](0150-events-local-time-resolution.md) | Wall-clock event times resolved by probing the zone's offsets; edits lock the event row | initial spec | `tests/unit/events/localtime.test.ts` |
| [0151](0151-events-teams-module.md) | Teams module: every tree, team membership and event team write locks the org row first and re-reads access under the lock | Addendum A (teams) | `tests/db/teams/races.test.ts` |
| [0152](0152-events-seated-ticket-types.md) | Seated ticket types are created whole from their labels and never change shape | Addendum B (seats) | `tests/db/events/routes.test.ts` |

## orders

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0200](0200-orders-locking-idempotency-expiry.md) | Orders: one lock order, idempotency in the order's transaction, expiry on touch and by a sweeper | initial spec | `tests/db/orders/create.test.ts` |
| [0201](0201-orders-addendum-b.md) | Orders under Addendum B: promo and seat orders lock their ticket types first; codes follow the caller's email | Addendum B | `tests/db/orders/addendum-b.test.ts` |

## money

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0250](0250-money-locking-and-check-order.md) | Refunds and event cancellation lock event, orders, tickets, then ticket types, and check in a fixed order | initial spec | `tests/db/money/balance.test.ts` |
| [0251](0251-money-lead-scope.md) | Refunds, the ledger and event cancellation follow the event's current team | Addendum A (teams) | `tests/db/money/teams.test.ts` |
| [0252](0252-money-refunded-order-state.md) | A refunded order is 409 `invalid_order_state`; a replayed key answers before the state check | Follow-up T3 (C-378) | `tests/db/money/refunds.test.ts` |
| [0253](0253-money-fees-tax-refunds.md) | Refunds, event cancellation and the ledger summary carry fees and tax | Addendum B (fees and tax) | `tests/db/money/identity.test.ts` |
| [0254](0254-money-ledger-one-snapshot.md) | The ledger page and its summary are read in one statement, so one snapshot | holdout C-402 | `tests/db/money/ledger.test.ts` |

## door

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0300](0300-door-checkin-csv-covers.md) | Check-in as one conditional update; CSV import all-or-nothing on stock; covers sniffed and stored in Postgres | initial spec | `tests/db/door/door.test.ts` |

## webhooks

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0350](0350-webhooks-delivery-and-ssrf.md) | Webhook delivery from a leased outbox, pinned to the checked address | initial spec | `tests/db/webhooks/webhooks.test.ts` |
| [0351](0351-webhooks-unresolvable-hosts.md) | Unresolvable webhook hosts: accepted at registration unless the name marks them internal | Answered by Pierre (organizer), 12:11 PM | `tests/unit/webhooks/names.test.ts` |
| [0352](0352-webhooks-lead-scoped-routes.md) | Webhook routes under Addendum A: owners manage every webhook, leads only their own | Addendum A (teams) | `tests/db/webhooks/webhooks.test.ts` |
| [0353](0353-webhooks-special-use-ranges.md) | Webhook targets: special-use address ranges are blocked, and host names are canonicalised before the name rules | Security review (Gemini audit 15:57 item 10) | `tests/unit/webhooks/address.test.ts` |

## gates

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0400](0400-gates-race-and-latency-scripts.md) | Concurrency and latency are proven by k6 scripts that check invariants through the public API | initial spec | `gates/load/` |

## logsafety

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0520](0520-logsafety-log-capture-from-the-real-process.md) | The log-safety test runs the real server process at trace level and searches everything it writes | initial spec | `tests/db/security/logs.test.ts` |

## promos

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0600](0600-promos-redemption-claims.md) | Promo redemptions: one claim row per (code, user) plus a counter checked in one conditional UPDATE | Addendum B (promo codes) | `tests/db/promos/redeem.test.ts` |

## seats

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0650](0650-seats-seat-rows-and-lock-order.md) | Seats: seat rows decide which seat, one lock order for every seat writer | Addendum B (reserved seats) | `tests/db/seats/hold.test.ts` |

## transfers

| # | Decision | Trigger | Held by |
|---|---|---|---|
| [0700](0700-transfers-one-conditional-update.md) | Transfers: one conditional UPDATE decides every race with check-in, refund and transfer | Addendum B (transfers) | `tests/db/transfers/transfers.test.ts` |
