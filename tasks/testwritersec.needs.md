# testwritersec needs

## N1. Resolved

The lead fixed owns_check.py in 4a72bfd; the suite landed at 0242ffd.

## N2. Withdrawn

I filed this against the earlier reading (staff 403 before a missing sub-resource's 404). ambiguities.md was corrected at 12:37 to existence first, and the app already does that. precedence.test.ts now asserts 403 on an existing sub-resource and 404 on a missing or foreign one. Nothing to do.

## Assumptions this suite makes (no spec text beyond the Permissions table)

- A1. Staff removing themselves (`DELETE /members/{own id}`) is 403: "Manage members" is owner-only and the spec has no leave route. escalation.test.ts asserts it.
- A2. `Authorization` with a scheme other than Bearer (Basic, or a bare token) is 401, like a missing token ("Authenticated requests send `Authorization: Bearer <token>`").
- A3. Body fields that name another org, event or user (`org_id`, `event_id`, `user_id`, `owner_id`, `role`, `status`) on create or PATCH are ignored ("Unknown fields are ignored", contract.md): the path and the token decide ownership.
- A4. Query parameters naming another org or user (`org_id`, `user_id`, `email`, `event_id`) never widen an org or /me list.
