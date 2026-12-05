# money lane: disputes

## C-052: "404 comes before 403"

- File: `tests/conformance/runtime.test.ts`, describe "error format and statuses", test "C-052 404 comes before 403". It sends `POST /api/orgs/{orgId}/events/{GHOST}/cancel` as staff of the org and expects 404 `not_found`.
- Spec quote (SPEC.md, Error format): "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." Also (Permissions): "A member forbidden from an action in their own org gets 403 `forbidden`. A non-member gets 404 for anything inside an org."
- The test was written before the lead's reading in `docs/spec/ambiguities.md` ("Owner-only routes on a sub-resource": membership 404, then role 403 whether or not the sub-resource exists, then the sub-resource 404). `tasks/money.md` Follow-up T1 asks for 403 on this exact request, and lane money landed it in `3306e5c`, so this test now fails by design. `C-132 staff managing webhooks get 403` in `orgs-members.test.ts` fails for the same reason on the webhooks route.
- Asked: either rewrite C-052 to an example where 404 and 403 still compete under the recorded reading (staff of org A calling an owner-only route under org B is 404, never 403), or, if the lead reverses the reading, tell lane money and it will put the sub-resource lookup back before the role check. Lane money has also flagged in `tasks/money.needs.md` that a hidden suite written from the spec alone may well pick this test's reading.
- **Resolved (12:35, triage pass 7).** The lead withdrew the role-before-existence reading; `tasks/money.md` Follow-up T2 restores 404 before 403. T1 was reverted on main in `8d4e61e`, and C-052 passes again. No test change needed.
