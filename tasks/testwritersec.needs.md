# testwritersec needs

## N1. owns_check.py refuses this lane its own Owns line (blocks every land)

`scripts/owns_check.py` hardcodes `lane != "testwriter"` for `tests/conformance/` and `lane not in ("testwriter", "intake")` for `docs/spec/`. This lane is `testwritersec`, and `tasks/testwritersec.md` says it owns `tests/conformance/tenancy/` and `docs/spec/clauses.json`. `scripts/land.sh` already accepts the branch for both (its `case` matches `*testwriter*`), but owns_check exits 5:

    land: OWNERSHIP tests/conformance/tenancy/matrix.ts: only the testwriter lane changes conformance tests

Request: in owns_check.py, use the same rule as land.sh, e.g. `"testwriter" not in lane` for tests/conformance/ and `not any(k in lane for k in ("testwriter", "intake"))` for docs/spec/, so the Owns line decides. The suite is committed and green locally on this branch (92/92 against my stack), waiting on this.

## N2. Staff on owner-only sub-resources get 404 for a missing id; ambiguities.md says 403 (app finding, for the owning lanes)

ambiguities.md ("Owner-only routes on a sub-resource") decides: membership first (404), then role (403 for staff, whether or not the sub-resource exists), then the sub-resource (404). On main at dc37fbf every owner-only sub-resource route checks the sub-resource first. As staff of the org, with an id that does not exist:

    POST   /api/orgs/{org}/events/{ghost}/cancel                -> 404 (decision: 403)
    POST   /api/orgs/{org}/orders/{ghost}/refunds               -> 404 (decision: 403)
    DELETE /api/orgs/{org}/webhooks/{ghost}                     -> 404 (decision: 403)
    GET    /api/orgs/{org}/webhooks/{ghost}/deliveries          -> 404 (decision: 403)
    PATCH|DELETE /api/orgs/{org}/members/{non-member or ghost}  -> 404 "Not a member of this org" (decision: 403)

Failing tests: tests/conformance/tenancy/precedence.test.ts, the three "... whether or not ..." tests (C-053 C-143). Owners: events (cancel), money (refunds), webhooks (T2 already queued), identity (members).
Note for the lead: a literal reader of "401, 404, 403" could pick 404 here ("Resource doesn't exist"). The recorded decision is 403 and the tests follow it. If you reverse the decision, tell me and I will flip these tests.

## Assumptions this suite makes (no spec text beyond the Permissions table)

- A1. Staff removing themselves (`DELETE /members/{own id}`) is 403: "Manage members" is owner-only and the spec has no leave route. escalation.test.ts asserts it.
- A2. `Authorization` with a scheme other than Bearer (Basic, or a bare token) is 401, like a missing token ("Authenticated requests send `Authorization: Bearer <token>`").
- A3. Body fields that name another org, event or user (`org_id`, `event_id`, `user_id`, `owner_id`, `role`, `status`) on create or PATCH are ignored ("Unknown fields are ignored", contract.md): the path and the token decide ownership.
- A4. Query parameters naming another org or user (`org_id`, `user_id`, `email`, `event_id`) never widen an org or /me list.
