# 0352. Webhook routes under Addendum A: owners manage every webhook, leads only their own

## Status
Accepted, 2026-12-05. Trigger: Addendum A (teams), "Leads" and permission rule 5. Builds on the teams contract ([0005](0005-lead-teams-access-policy.md)) and readings B1, B3 and "Owners see every webhook" in docs/spec/ambiguities.md.

## Context
"A lead can create, list and delete webhooks, using the existing webhook routes. A lead's webhook belongs to that lead ... and the lead only sees and deletes their own webhooks. Webhooks created by an org owner receive everything, as before." The v1 routes were owner-only. SPEC.md orders problems 401, 404, 403, 400, 409, and follow-up T3 kept "staff naming an unknown webhook get 404".

## Decision
- Every webhook route starts from `orgAccess` (404 for a non-member) and admits the caller through `requireOwnerOrLead`.
- Create stores `lead_user_id` as null when the caller is an owner (org-wide, also for an owner who leads teams) and as the caller's id for a staff lead. The response shape is unchanged.
- Which webhooks a caller manages is a SQL condition on every query (list, lookup, delete): an owner the whole org, a lead `lead_user_id = caller`. Another user's webhook is therefore 404 to a lead, never a 403 that would confirm it exists.
- A caller who leads no team (a team member, staff in no team, a former lead) gets 403 on every route (reading B3). For delete and deliveries the webhook is looked up first across the org, so an unknown id is 404 before that 403, as in v1.
- A lead reads the deliveries of their own webhooks (reading B1).
- List cursors are bound to the caller's scope (`webhooks:<org>` for owners, `webhooks:<org>:<user>` for a lead), so a lead's cursor is 400 on the owner's list and the reverse.
- Fan-out is not decided here: `enqueueWebhookEvent` (src/shared/outbox.ts) writes a delivery for a lead's webhook only if its lead leads the event when the action commits. The worker sends whatever was enqueued.

## Alternatives rejected
- Check ownership after loading the webhook (`if row.lead_user_id !== caller`): the CLAUDE.md rule puts ownership in the query, and a forgotten branch would leak another lead's webhook.
- 403 for a lead on another's webhook: the addendum says the lead only sees their own; a 403 would reveal that the id exists.

## Consequences
A former lead's webhooks stay, are visible and deletable by an owner, and receive nothing until their user leads an event again.

## Held by
`tests/db/webhooks/webhooks.test.ts` ("a lead creates, lists and deletes their own webhooks; ...", "a lead's list cursor is bound to their own list", "a team member and staff in no team get 403 ...", "an owner who also leads a team creates an org-wide webhook", "a lead's webhook receives only events they lead when the event fires; ...").
