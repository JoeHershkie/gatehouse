# Lane: testwritersec

- Goal: a black-box tenancy and role suite: for every route in SPEC.md, prove that no caller can read or change another org's data or act above their role, with the exact status the spec requires.
- Owns: `tests/conformance/tenancy/` `docs/spec/clauses.json`
- Reads: docs/spec/ (SPEC.md "Domain model and roles", "Permissions", the error precedence rules and every route table; clauses.json; contract.md; ambiguities.md); to run the suite only: Makefile, docker-compose.yml, package.json, tsconfig.json, eslint.config.js. Never src/, db/ or builder task files.
- Acceptance: for every route, tests for: no token (401), a bad or logged-out token (401), a user from another org (404, never 403), an attendee (404 inside an org), staff on owner-only actions (403), the buyer versus another user on order routes (404) and versus org staff (403 on pay and cancel), IDs from org A used under org B's path (404), and role changes that would escalate (staff adding or promoting members, a member editing their own role). `make verify` green.
- Out of scope: functional behaviour already covered by the main test writer in the rest of tests/conformance/.
- Notes:
  - Runs beside the main test writer (lane testwriter), which owns the rest of tests/conformance/. Touch only tests/conformance/tenancy/; write your own small HTTP helpers there.
  - In docs/spec/clauses.json change only `uncovered_at_most`, to the real uncovered count `python3 scripts/trace_check.py` prints. After every rebase, recompute it: a conflict on that line is resolved by taking the new real count.
  - Same runner and conventions as tasks/testwriter.md: node:test, titles start with the clause ids, base URL from CONFORMANCE_BASE_URL, then BASE_URL, then http://localhost:8080, every test makes its own users and orgs.
- ADR: 0500-0519

## Follow-up T1 (from triage, answer to needs N2): flip the "whether or not" precedence tests
- The decision you followed was withdrawn at 12:37 (see `docs/spec/ambiguities.md`, "Owner-only routes on a sub-resource", corrected). SPEC.md: "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." Staff naming a sub-resource that does not exist (cancel, refunds, webhooks delete and deliveries, members PATCH and DELETE on a non-member) get 404; staff on one that exists get 403. Flip the three "... whether or not ..." tests in `tests/conformance/tenancy/precedence.test.ts` to that before landing. Your A1 to A4 assumptions stand.

## Twist 1 (Addendum A, teams)
- Extend the tenancy suite with the team positions: a table-driven matrix over every org-scoped route for owner, staff in no team, and team member and lead placed at the event's team, an ancestor, a descendant, a sibling, and in no team that touches the event, expecting 200/201/204, 403 or 404 exactly as the contract's "access policy" and ambiguities.md "Event access by role, cell by cell" say. Cross-org team ids (team routes, `parent_team_id`, event `team_id`, `user_id` from another org) are 404. Only `tests/conformance/tenancy/`; recompute `uncovered_at_most` after each rebase.

## Twist 2 (Addendum B)
- Who sees a ticket code after a transfer (C-829, C-831 to C-835, C-854 to C-858): table-driven over caller (new holder, previous holder, buyer, owner, staff in no team, staff in a team covering and not covering the event, another org's owner, outsider) x route (`GET /api/tickets/{id}`, transfer, order detail, my orders, my tickets, attendee list, CSV export, check-in, webhook payload), with email case variants. Expected: a code only for the holder, and for owners and staff only through check-in.
- Promo-code routes through the Addendum A matrix (C-684 to C-692): staff in a team on an uncovered event 404, another org 404, a promo of another event 404.
- The seat map is public only for published events (C-798, C-799).

## Follow-up T1 (lead, 15:28): ledger summary keys under Addendum B
- `tests/conformance/tenancy/isolation.test.ts:83` (C-368, C-679) deep-equals the ledger summary to the v1 three keys; Addendum B adds `fees_cents` and `tax_cents` (C-778). Compare the keys the test cares about, or expect all five.

## Follow-up T2 (lead, 16:20): edge sweep of tenancy and roles
- Every org-scoped route, Addendum A and B included: an id of another org in the path and in the body is 404 with the same body as an unknown id, never 403 and never a different message.
- A role by route matrix for the Teams roles: org owner, staff in no team, team member, team lead, lead of an ancestor team, lead of a sibling team, former lead, attendee, another org's owner. For each route, the status the spec gives, and on list and export routes exactly the rows that role may see.
- Precedence with ids in the body follows ambiguities.md N3 as it stands; check that every route applies it the same way.
- A new test that fails means the app is wrong: never relax it. Put each failure in tasks/testwritersec.needs.md for the lead.
