# 0400. Concurrency and latency are proven by k6 scripts that check invariants through the public API

## Status
Accepted, 2026-12-05 11:40. Trigger: initial spec.

## Context
SPEC.md scores 15 points on "Concurrency tests: overselling, double payment, double check-in, ledger balance" and requires that "Under 50 concurrent clients, p95 latency stays under 500 ms on reads and order creation", measured "on an org with 100 events, 10,000 tickets and 5,000 ledger entries". Unit and database tests prove each lock in isolation; we also need proof on the running stack, against the same HTTP surface the graders use.

## Decision
- One k6 script per invariant in `gates/load/`, run by `gates/gate.sh load-local` and `gates/gate.sh all`: `race-oversell`, `race-idempotency`, `race-double-pay`, `race-double-checkin`, `race-ledger` (concurrent refunds and purchases) and `race-last-owner`, plus `latency`.
- Each race round makes a fresh org, fires every conflicting request in one `http.batch` so they overlap, then reads the final state back and checks an invariant that must hold for any interleaving: for example "remaining = quantity - units the winners hold", "gross = total of the orders whose payment returned 200", "owners left = initial owners minus the targets of successful requests". Replies are checked too: every loser must carry the spec's code (`sold_out`, `invalid_order_state`, `already_checked_in`, `already_refunded`, `idempotency_conflict`, `last_owner`).
- A round that cannot be set up, any 5xx, any broken invariant, or a run where no round reached its check fails the gate (k6 exit 99). The last guard exists because k6 passes a rate threshold that saw no samples.
- The latency script seeds the measured dataset in `setup()` through the public API only (register, org, events, ticket types, orders, payments, CSV import), into a fresh org with throwaway users each run, then runs 50 closed-loop virtual users over the seven routes SPEC.md lists, at default `limit`, with a p95 threshold per route and a body check per reply.
- `gates/auth.sh` registers a throwaway user with a random email and password on each call.

## Alternatives rejected
- Seeding once per stack with a fixed seed user: it needs a committed password, and the seeded org would drift as other scripts add data. Seeding takes seconds through `http.batch`, so every run seeds afresh.
- Seeding through SQL: it would bypass the code paths being measured and tie the scripts to one schema.
- Asserting exact fill counts in the oversell race: with mixed order sizes, a correct app can legitimately leave units unsold. The script instead checks that every refused order asked for more than was left at the end, which also catches false `sold_out` replies.

## Consequences
The scripts run against any build that keeps the contract. A contract change to a response shape breaks them loudly (as a setup failure), not silently. They add a few minutes to `gate.sh all`.

## Held by
`gates/load/*.js`, run by `gates/gate.sh load-local`; each race was checked to fail against a build with the relevant lock removed.
