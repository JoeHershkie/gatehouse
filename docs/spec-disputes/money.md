# money lane: disputes

## C-052: "404 comes before 403"

- File: `tests/conformance/runtime.test.ts`, describe "error format and statuses", test "C-052 404 comes before 403". It sends `POST /api/orgs/{orgId}/events/{GHOST}/cancel` as staff of the org and expects 404 `not_found`.
- Spec quote (SPEC.md, Error format): "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." Also (Permissions): "A member forbidden from an action in their own org gets 403 `forbidden`. A non-member gets 404 for anything inside an org."
- The test was written before the lead's reading in `docs/spec/ambiguities.md` ("Owner-only routes on a sub-resource": membership 404, then role 403 whether or not the sub-resource exists, then the sub-resource 404). `tasks/money.md` Follow-up T1 asks for 403 on this exact request, and lane money landed it in `3306e5c`, so this test now fails by design. `C-132 staff managing webhooks get 403` in `orgs-members.test.ts` fails for the same reason on the webhooks route.
- Asked: either rewrite C-052 to an example where 404 and 403 still compete under the recorded reading (staff of org A calling an owner-only route under org B is 404, never 403), or, if the lead reverses the reading, tell lane money and it will put the sub-resource lookup back before the role check. Lane money has also flagged in `tasks/money.needs.md` that a hidden suite written from the spec alone may well pick this test's reading.
- **Resolved (12:35, triage pass 7).** The lead withdrew the role-before-existence reading; `tasks/money.md` Follow-up T2 restores 404 before 403. T1 was reverted on main in `8d4e61e`, and C-052 passes again. No test change needed.

**Testwriter note.** The lead reversed the reading. `docs/spec/ambiguities.md` ("Owner-only routes on a sub-resource", corrected 12:37) now follows SPEC.md's literal order: membership 404, then the sub-resource's existence 404 (staff included), then role 403. Two tests cover it now. "C-052 404 comes before 403" uses cases where 404 wins under either reading: staff of org A on org B's owner-only routes, and an org id that does not exist. "C-052 C-143 staff on an owner-only action get 404 for a target that does not exist and 403 for one that does" pins the corrected reading on event cancel, refunds, webhook delete and deliveries, and member PATCH and DELETE.

## C-396 / C-778: tests pin the v1 three-field ledger summary

- Spec quote (SPEC.md, Addendum B, Ledger): "`summary` gains `fees_cents` and `tax_cents`: the fees and tax that have been charged and not refunded." `docs/spec/clauses.json` marks C-396 superseded by C-778, and `docs/spec/contract.md` "Twist 2" gives the summary as `{gross_cents, refunded_cents, net_cents, fees_cents, tax_cents}`.
- Since `95ac94e` the ledger returns all five fields. These tests compare the whole summary object, or its keys, to the three v1 fields, so they fail on the two new fields only. Every v1 value they check is still correct:
  - `ledger.test.ts` "C-396 C-397 C-398 C-399 summary is {gross_cents, refunded_cents, net_cents} summed from the entries" (keys equal to the three v1 names)
  - `ledger.test.ts` "C-396 an org with no activity has an empty ledger and a zero summary"
  - `ledger.test.ts` "C-400 pending, declined and cancelled orders add nothing to gross_cents"
  - `ledger.test.ts` "C-679 the summary covers the whole org on every page"
  - `refunds.test.ts` "C-390 a refund of a free order writes a refund entry of 0"
  - `csv-import.test.ts` "C-461 C-460 an import writes no ledger entry and creates no order"
  - `tenancy/isolation.test.ts` "C-368 C-679 the ledger and its summary count only the org's own money"
- Asked: compare the three v1 fields, as `team-leads.test.ts` `summaryOf` already does, or add `fees_cents: 0, tax_cents: 0` where the world has no fees or tax. Retag the keys test to C-778. Lane money's own tests of the v3 values are in `tests/db/money/identity.test.ts` and `balance.test.ts`.

- **Update (lane money, after the testwriter's Twist 2 commit "Conformance: fees and tax (C-744 to C-781) ...").** The ledger, refunds and CSV-import tests now pass. One is left: `tenancy/isolation.test.ts` "C-368 C-679 the ledger and its summary count only the org's own money" still compares the summary to `{ gross_cents: 5000, refunded_cents: 0, net_cents: 5000 }`.

**Testwriter note (C-396 / C-778 update).** `tenancy/isolation.test.ts` is in `tests/conformance/tenancy/`, which lane testwritersec owns; the lead routed it there (`tasks/testwritersec.md`, Follow-up T1). This lane does not edit it.

**Resolved (C-396 / C-778).** Lane testwritersec fixed the last test in 48e6a1b: `tenancy/isolation.test.ts` now compares the five Addendum B keys (`fees_cents: 0, tax_cents: 0` added). Every test this entry lists compares the v3 summary on main at 0e91d06.
