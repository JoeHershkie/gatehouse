# Twist 1: Addendum A, Teams (spec v2, received 12:59 PM ET)

Spec text: `docs/spec/SPEC-v2.md` (appended to `docs/spec/SPEC.md`). Contract: `docs/spec/contract.md`, "Twist 1". Readings: `docs/spec/ambiguities.md`, "Addendum A" (B1 to B8 go to the organisers). Kinds: data model change and auth model change (big-twists.md rows 1 and 2). Tag `pre-twist-1`.

Builder lane: events

## Split of the work
- Lead, contract land (landed 69947e6; call sites now moved by each owning lane in parallel, see each tasks/<lane>.md "Update (lead, 13:17)"): `db/migrations/002_teams.sql`; `team_too_deep`, `team_cycle`, `team_not_empty` in `src/shared/errors.ts`; team role type in `src/shared/types.ts`; `team`, team member and `event.team_id` in `src/shared/serialize.ts`; the access policy in `src/shared/access.ts`, with `requireMember` and `requireOwner` removed; `enqueueWebhookEvent` in `src/shared/outbox.ts` takes the event id and applies the lead fan-out rule. In the same land the lead moves every call site onto the policy, since removing the old functions forces it: `events/routes.ts`, `door/scope.ts`, `orders/payment.ts` (`orderAccess`), `orders/reads.ts` (`listOrgOrders`), `money/refunds.ts`, `money/ledger.ts`, `money/cancel.ts`, `webhooks/routes.ts`, `identity/member-routes.ts`, and every `enqueueWebhookEvent` caller. With no teams in the database, behaviour is unchanged (v1 tests stay green).
- Builder lane events: the new `src/modules/teams/` (all seven team routes, depth, cycle and delete rules, the managing-teams rules through the policy, races) and `team_id` on event create and update (the policy decides who may set or change it). Then run the twist clauses below to green and file anything outside its Owns line in `tasks/events.needs.md` for the lead.

## Clauses to turn green
- New: C-572 to C-667 (teams routes, event `team_id`, words, permission rules 1 to 9, managing teams, events and teams, leads, constraints, error codes).
- Replacements of v1 clauses: C-668 (C-117), C-669 (C-120), C-670 (C-126), C-671 (C-129), C-672 (C-132), C-673 (C-138), C-674 (C-143), C-675 (C-145), C-676 (C-146), C-677 (C-367), C-678 (C-369), C-679 (C-393), C-680 (C-487), C-681 (C-490), C-682 (C-492), C-683 (C-497).

## Clauses that must stay green
- Every other active clause (C-001 to C-571 except the 16 superseded above). The ones the twist touches most: the role and tenancy clauses (C-116, C-118, C-119, C-121 to C-125, C-127, C-128, C-130, C-131, C-133 to C-137, C-139 to C-142, C-144, C-147, C-569), precedence (C-052 and the error format clauses), the ledger invariants (C-392, C-394 to C-402) for owners, webhook delivery and "exactly one logical delivery per subscribed webhook" for owner webhooks, the public event routes (C-233 to C-240, C-439 to C-441), and the whole `tests/conformance/tenancy/` suite for callers in no team.
- Tests that name only a superseded id fail or warn on purpose until the test writer rewrites them (`retired_tags_at_most` = 59 at intake).

## Tests the lead asks for (test writers)
- A table-driven matrix: route x caller (owner; staff in no team; team member of the event's team, of an ancestor, of a descendant, of a sibling; lead likewise; outsider) expecting 200/201/204, 403 or 404, for every org-scoped route (main suite and `tests/conformance/tenancy/`).
- Races: concurrent team moves that would build a cycle or pass level 5 (exactly one succeeds); a team delete against an event moving into it; adding a team member while removing them from the org; removing a user's last two teams at once by two leads.
- Depth limit at 5 and 6, on create and on move of a subtree; cycle on itself and on a deep descendant.
- Lists under rule 8: org events, org orders, ledger (items and summary) for a lead and a team member; CSV export and attendees of an uncovered event 404.
- Lead webhooks: fan-out decided when the event fires (move the event, then trigger), owner webhooks still receive everything, event payloads carry `team_id`, ticket codes never appear.
