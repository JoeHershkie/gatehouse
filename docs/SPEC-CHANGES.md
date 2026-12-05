# Spec changes

Every addendum the organisers released, what it changed in the code and tests, and the commit that absorbed it. The spec as first released is kept verbatim in [spec/SPEC-v1.md](spec/SPEC-v1.md); [spec/SPEC.md](spec/SPEC.md) is always the current text.

| Addendum | Released | What changed | Files and tests | Commit |
|---|---|---|---|---|
| A: Teams (spec v2) | 12:59 PM ET | Nested teams inside an org; staff in a team see only events of their team's subtree (404 for the rest, lists filtered); team leads refund, read the ledger and own webhooks for events they lead; new routes under `/api/orgs/{orgId}/teams`; `team_id` on events; codes `team_too_deep`, `team_cycle`, `team_not_empty`. 16 v1 permission clauses superseded (C-668 to C-683), 96 new (C-572 to C-667). | `db/migrations/002_teams.sql`; the access policy in `src/shared/access.ts` replaced per-route role checks ([ADR 0005](adr/0005-lead-teams-access-policy.md)); lead-scoped webhooks ([ADR 0352](adr/0352-webhooks-lead-scoped-routes.md)); every module moved onto the policy; readings B1 to B8 in [DECISIONS.md](../DECISIONS.md). Tests: the conformance suite for C-572 to C-683, v1 permission tests retagged to their successors. | 0305c2c (intake), 69947e6 (contract), 9c7f3cd, d59fb97, 1291ff0, d1b7fdb (lanes) |
