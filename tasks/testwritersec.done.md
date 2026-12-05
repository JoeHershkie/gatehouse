# testwritersec: done

## Rerun on main at 36860b8

Stack built from 36860b8 with `WEBHOOK_ALLOWED_HOSTS=host.docker.internal`: tenancy/ has 303 tests, 303 pass, 0 fail, 0 skipped (fan-out included), about 3 minutes 15 seconds with `--test-concurrency=2`. The app log has no 5xx and no error lines. `make verify` passes. trace_check: 852 of 852 active clauses tested, so `uncovered_at_most` stays 0. Nothing new for this lane in its task file or in ambiguities.md since the T2 land.

## Follow-up T2 (edge sweep), landed e751919 and the commit after it

Run on a stack built from main at 352e917: tenancy/ has 303 tests, 301 pass and 0 fail. The 2 skipped are fan-out tests that need `WEBHOOK_ALLOWED_HOSTS` in the test environment. `uncovered_at_most` stays 0 (852 of 852).
- team-matrix.test.ts: three more positions on all 42 cells: a former lead (removed from their only team), an attendee who bought a ticket to the event, and another org's owner. That makes 16 positions.
- rows.test.ts: 9 roles (owner, staff in no team, team member, lead, ancestor lead, sibling lead, former lead, attendee, another org's owner) over 6 events (root, event, child, sibling, apart, no team). For each role, every list and export holds exactly the rows it may see: org events, org orders, ledger items and summary, attendees, CSV export, promo codes, webhooks, teams, team members, org members, /api/orgs, /me/orders and /me/tickets. The checks use pages of 100 and pages of 1.
- bodies.test.ts: another org's id in a body answers exactly as an unknown id (`team_id`, `parent_team_id`, `user_id` 404; order `ticket_type_id`, refund `ticket_ids`, promo `ticket_type_ids` 400; check-in code 404; promo code 400 `invalid_promo_code`). The body-id order (403, then 400, then 404) is checked on team member add, team create and move, event create and edit, and refunds.
- paths.test.ts: on every route inside an event they do not cover, staff in a team get the same 404 body as for unknown ids. The org's own staff naming org B's ids under org A's path get the unknown-id 404 on every nested route, never 403. Under the caller's own event, another org's ticket type, promo code or member gets the same 404 as an unknown one, and so does another lead's webhook.
- Nothing failed on the app, so no new app findings. Assumptions A8 to A11 are in the needs file.

First suite land 0242ffd (v1 routes). Twist 1 and Twist 2 extension landed at c118225 and after (see the git log of `tests/conformance/tenancy/`). `uncovered_at_most` stays 0 (trace_check: 852 of 852 active clauses tested).

Run on a stack built from a8904ad with `WEBHOOK_ALLOWED_HOSTS=host.docker.internal`: 268 tests, 268 pass, about 3 minutes with `--test-concurrency=2` on the shared Mac. Rerun on 0f212c7 (main at the time): 268 of 268 pass, fan-out included, no 5xx or error lines in the app log. (On c118225, one failed: the app finding below, fixed on main by 8311ec9.)

## What it proves

Every authenticated route in SPEC.md and both addenda (50, one table in `routes.ts`: v1 routes, the 7 team routes, the 3 promo code routes and the 2 ticket holder routes) runs through:
- unauthenticated.test.ts: no token, a garbage, forged or logged-out token, Basic auth and a bare token are 401 on real and unknown ids, and the org (snapshot over org, members, events, ticket types, attendees, promo codes, teams and team members, orders, ledger, webhooks) is unchanged.
- outsiders.test.ts, staff.test.ts, cross-path.test.ts, indistinguishable.test.ts, order-routes.test.ts, holders.test.ts: another org's owner and staff, an attendee and a stranger get 404 on every org route; staff get 403 on every owner-only route (team create, rename, move, delete and membership included); one org's ids under another org's path are 404, also for an owner of both; refusals for another org's ids match those for unknown ids; on the two ticket routes, everyone but the holder (the event org's owner and staff included) gets 404.
- team-matrix.test.ts (Addendum A): 13 positions (owner, an owner in a team, staff in no team, member and lead of the event's team, an ancestor, a descendant, a sibling and an apart team) on 19 event-scoped routes for an event in a team and in none, and on 23 org routes, each cell asserting 2xx, 403 or 404 per ambiguities.md "Event access by role, cell by cell", with a "nothing changed" check after every refused write.
- escalation-teams.test.ts: members and leads cannot join, create, rename, move or delete teams above or beside them; staff in no team cannot join a team; another org's users and teams are 404; body fields naming another org or team are ignored.
- codes.test.ts (Addendum B): after two transfers, 9 callers (new holder, previous holder, buyer, owner, staff in no team, staff covering and not covering, another org's owner, an outsider) on the ticket, transfer, order, my orders, my tickets, attendees, CSV and check-in routes: a code appears only for its holder, and owners and staff get one only through check-in; email case variants match the holder.
- fanout.test.ts: an event's transfer, check-in, payment, refunds and cancel reach the owner's webhook and the event's lead, never a sibling team's lead or another org, and no payload holds a code. Skipped unless `WEBHOOK_ALLOWED_HOSTS` is set.
- addendum-b.test.ts: promo codes of another event or org are 404 under this event and never redeem here; seat maps are public only for published events and this event's ticket types.
- precedence.test.ts, precedence-addenda.test.ts: 401, 404, 403, 400, 409 on every route family, including staff in a team on an uncovered event (404 before everything) and transfers (404, then 400, then 409).
- escalation.test.ts, isolation.test.ts: as before (v1 role changes, list isolation, idempotency keys per user).

## App findings
- C-052 C-632 (needs N6): staff who may not manage a team got 403, not 404, removing a user who is not in the team. Fixed on main by 8311ec9; the test passes from a8904ad.
- Nothing is failing in tenancy/ on a8904ad.

## Stubs and limits
- No stubs. Assumptions A1 to A7 and the open question N3 (precedence of ids in the body) are in tasks/testwritersec.needs.md.
- Not covered here: expired tokens (24 h, no hook to shorten them).
