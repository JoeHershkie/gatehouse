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

## N3. Question for the organisers: a 404 for an id in the body against a 403 or 400 on the same request

SPEC.md: "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." ambiguities.md ("Precedence on team routes", Addendum A) puts ids named in the body after the role check and after body validation: `user_id` not an org member, or `parent_team_id` not a team of this org, is 404 only after 403 (the right to manage the team) and after 400 (the rest of the body).
- Staff who may not manage a team, adding a user of another org: the reading in ambiguities.md gives 403; a literal reader of the precedence sentence would expect 404.
- An owner creating a team with an empty name under a `parent_team_id` that does not exist: ambiguities.md gives 400; a literal reader would expect 404.
The tenancy suite asserts neither combination (the spec is ambiguous, so it asserts nothing there). Worth asking in the room which order the hidden tests use for ids in the body. Path ids are not in question: they are 404 first everywhere, and the suite asserts that.

## N4. Assumptions added for the addendum matrices

- A5. A lead calling DELETE or GET deliveries on a webhook they do not own is 404 ("the lead only sees and deletes their own webhooks", B1 "another's is 404"); staff who lead nothing get 403 on the same webhook, which exists and is visible to them as an org member (the 12:37 correction).
- A6. Owners and staff never see a ticket code in GET /api/orders/{id}, attendee lists or CSV exports, only in a check-in response ("only the new holder and the org's owners and staff may see the new code", read with contract.md "code only when the caller is the holder"). The suite does not require the check-in response to carry the code, since the spec says "may".
- A7. ticket.transferred webhook payloads are not checked in tenancy/ (they need a receiver and WEBHOOK_ALLOWED_HOSTS); transfer-webhooks.test.ts in the main suite checks that the payload holds no code.
