# 0251. Refunds, the ledger and event cancellation follow the event's current team

## Status
Accepted, 2026-12-05 13:40. Trigger: Twist 1 (Addendum A, teams).

## Context
"A lead can refund orders for events they lead, using the existing refunds route." "A lead can view the ledger. It only contains entries for events they lead, and `summary` covers the same entries." "Events a staff member can't see are 404 for them, not 403." Ledger entries carry an order, not a team, and events can move between teams (reading B5 in `docs/spec/ambiguities.md`).

## Decision
- All three routes decide through the policy in `src/shared/access.ts` (`orgAccess`, `seesEvent`, `requireRefundRight`, `requireOwnerOrLead`, `ledEventsSql`, `requireVisibleEvent`, `requireOrgOwner`); none reads `memberships` or `team_memberships`.
- Refunds: membership (404), an order of the org whose event the caller sees (404), owner or lead of that event (403), body and key (400). The event's team is read again after the order row is locked, so a move that commits before the refund's lock is honoured.
- Ledger: an owner keeps the v1 query over `ledger_entries(org_id, seq)` with no join, so the p95 path is unchanged. A lead's page and summary both carry the same `EXISTS` condition through the entry's order to its event's current team, so moving an event moves its entries between leads' ledgers and the summary always matches the items.
- Cancel: an event the caller does not cover is 404 before the owner-only 403.

## Alternatives rejected
- Storing the team on each ledger entry at write time: entries would stay with the old team after a move, which contradicts "entries for events they lead" read at request time, and entries are insert-only, so they could not be corrected.
- One query for owners and leads with `TRUE` as the owner's filter: the planner still joins orders and events for every entry of the org, on the route the load test times.

## Consequences
A lead's ledger costs one join per entry of the org; leads' ledgers are not on the timed path.

## Held by
`tests/db/money/teams.test.ts`.
