# testwritersec: done

Suite landed on main at 52735d2 (first suite land 0242ffd). `tests/conformance/tenancy/`, 139 tests, all passing against a stack built from 52735d2 (47 s, concurrency 4 per file). `uncovered_at_most` stays 0 (trace_check: 571 of 571 active clauses tested).

What it proves, for every route in SPEC.md (38, from one route table in `routes.ts`):
- unauthenticated.test.ts: no token, a garbage token, a forged token, a logged-out token, Basic auth and a bare token without `Bearer` are each 401 `unauthenticated`, on real ids and on ids that do not exist, and the org's full state (snapshot over org, members, events, ticket types, attendees, orders, ledger, webhooks) is unchanged.
- outsiders.test.ts: on every org route, another org's owner and staff, an attendee who bought from the org and a stranger get 404 `not_found` and nothing changes; then the allowed role (staff on staff routes, owner on owner-only routes) succeeds.
- staff.test.ts: staff get 403 `forbidden` on every owner-only route, and nothing changes.
- cross-path.test.ts: on every nested route, org A's ids under org B's path and the reverse are 404 for each org's owner and for a user who owns both orgs.
- order-routes.test.ts: on pay and cancel, the org's owner and staff get 403 and everyone else gets 404; on GET, the buyer and the org's owner and staff read the order and everyone else gets 404.
- precedence.test.ts: 401 before 404 and 400; 404 before 403, 400 and 409 for non-members; 403 before 400 and 409 for staff; 400 before 409 for owners and buyers; for staff on owner-only sub-resources, 403 when the sub-resource exists and 404 when it is missing or belongs to another org.
- escalation.test.ts: staff cannot add, promote, demote or remove anyone (themselves included); non-members cannot add themselves; a removed member loses every org route at once; a demoted owner loses owner actions at once; roles hold per org; body fields (`org_id`, `event_id`, `user_id`, `owner_id`, `role`, `status`) cannot move or assign anything.
- isolation.test.ts: every list (orgs, members, events, org orders, ledger and summary, attendees, CSV export, webhooks, /me/orders, /me/tickets, public events with `?org=`) holds only its own rows, and query parameters naming another org or user do not widen it; drafts and cancelled events are 404 on public routes and for orders and waitlists; foreign ticket types, ticket codes and refund tickets are refused without side effects; order and refund idempotency keys are per user; waitlist entries are per user.
- indistinguishable.test.ts: a refusal for another org's real ids has the same status, code and message as one for ids that do not exist.

Stubs: none. Assumptions A1 to A4 are in tasks/testwritersec.needs.md (the lead confirmed them in T1).
Not covered here: expired tokens (24 h; there is no hook to shorten them).
