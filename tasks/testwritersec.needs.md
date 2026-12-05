# testwritersec needs

## N1. owns_check.py refuses this lane its own Owns line (blocks every land)

`scripts/owns_check.py` hardcodes `lane != "testwriter"` for `tests/conformance/` and `lane not in ("testwriter", "intake")` for `docs/spec/`. This lane is `testwritersec`, and `tasks/testwritersec.md` says it owns `tests/conformance/tenancy/` and `docs/spec/clauses.json`. `scripts/land.sh` already accepts the branch for both (its `case` matches `*testwriter*`), but owns_check exits 5:

    land: OWNERSHIP tests/conformance/tenancy/matrix.ts: only the testwriter lane changes conformance tests

Request: in owns_check.py, use the same rule as land.sh, e.g. `"testwriter" not in lane` for tests/conformance/ and `not any(k in lane for k in ("testwriter", "intake"))` for docs/spec/, so the Owns line decides. The suite is committed and green locally on this branch (92/92 against my stack), waiting on this.

## N2. Withdrawn

I filed this against the earlier reading (staff 403 before a missing sub-resource's 404). ambiguities.md was corrected at 12:37 to existence first, and the app already does that. precedence.test.ts now asserts 403 on an existing sub-resource and 404 on a missing or foreign one. Nothing to do.

## Assumptions this suite makes (no spec text beyond the Permissions table)

- A1. Staff removing themselves (`DELETE /members/{own id}`) is 403: "Manage members" is owner-only and the spec has no leave route. escalation.test.ts asserts it.
- A2. `Authorization` with a scheme other than Bearer (Basic, or a bare token) is 401, like a missing token ("Authenticated requests send `Authorization: Bearer <token>`").
- A3. Body fields that name another org, event or user (`org_id`, `event_id`, `user_id`, `owner_id`, `role`, `status`) on create or PATCH are ignored ("Unknown fields are ignored", contract.md): the path and the token decide ownership.
- A4. Query parameters naming another org or user (`org_id`, `user_id`, `email`, `event_id`) never widen an org or /me list.
