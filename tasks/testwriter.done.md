# testwriter: done (twist 2, Addendum B)

Acceptance for spec-twist step 5 holds on lane-testwriter, rebased onto main at 243eeb5:
- `python3 scripts/trace_check.py`: 852 of 852 active clauses tested; `uncovered_at_most` 0 and `retired_tags_at_most` 0 in `docs/spec/clauses.json` (191 and 33 at intake).
- New tests for every clause C-684 to C-874 (promo codes, fees and tax, seats, transfers, the webhook type and error codes), with `load/` races and `expiry/` waits, and `security/addendum-b.test.ts` for the new routes and fields.
- Superseded tags rewritten: the twist-1 role cells in `tests/conformance/tenancy/` (C-117 to C-497 to C-668 to C-683) and the twist-2 money and export tags (C-380, C-396, C-401, C-419, C-471, C-571 to C-776, C-778, C-781, C-764, C-765, C-827). Exact three-key summary comparisons and the export column list were rechecked against v3.
- Full run against main with the Addendum B contract: 1012 passed, 146 failed, 3 skipped. Every failing test names an Addendum B clause; every v1 and v2 test passes. Failing clause ids and counts per area are in `tasks/testwriter.needs.md`, "Twist 2 run", for lane orders and the other Addendum B lanes.
- Readings the new tests assume are in `tasks/testwriter.needs.md`, "Twist 2".
- Not done here: the caller x route code-visibility matrix and the promo-route Addendum A matrix belong to testwritersec (`tasks/testwritersec.md`, "Twist 2"); this suite has only the basics.

## Follow-up T3 (lead, 15:28; was labelled T2) and the open disputes: done
- `security/addendum-b.test.ts`: no body on GET or HEAD in the 401 tests; the injection test reads `items`, requires 200 and a list, and prints the response on failure. Disputes `promos.md` (1, 2) and `orders.md` (1) answered and resolved; `money.md` C-396/C-778 remainder routed to testwritersec (its folder).
- Hold-sensitive load races fixed (C-406, C-407, C-408 hold the unit with a paid order; C-286 and C-420 skip under a hold below 60 s).
- Rerun on main at c829b2d: every Addendum B clause passes; the remaining failures and their causes are in `tasks/testwriter.needs.md`, "Twist 2 rerun".
- `python3 scripts/trace_check.py`: 852 of 852 active clauses tested; `uncovered_at_most` 0, `retired_tags_at_most` 0.
- Perf file timeout (C-539) left alone, as the lead asked.

## Follow-up T4 (lead, 16:10): D5 order-creation precedence: done
- `tests/conformance/promo-precedence.test.ts`, one test per adjacent pair, each with both conditions at once and named "(D5, answered by Pierre 4:02 PM)": unknown code on a closed type is 400 `invalid_promo_code`; a used code on a closed type is `sales_closed`; a used and exhausted code is `promo_code_already_used`; an exhausted code on a sold-out type is `promo_code_exhausted`; an exhausted code on a sold seat is `promo_code_exhausted`. Each test first shows the losing error on its own, so a swapped order fails it.
- 5 of 5 pass on main at d5227f1: the app already follows D5, so lane orders has nothing to do. `event_cancelled` is not paired: Pierre's answer does not place it.

## Follow-up T2 (triage 13:50, amended by the lead 15:50): moving a cancelled event: done
- `teams.test.ts`, "teams: delete", landed in 0702290: an owner moves a cancelled event to another team and then to no team (200, `team_id` changed, still `cancelled`), and each emptied team then deletes with 204; `team_id` with `title`, `title` alone and `{}` on a cancelled event are 409 `event_cancelled` and change nothing; the current `team_id` alone (a team, and `null` on an event with no team) is 409 `event_cancelled`; moving a cancelled event keeps the move rules (a lead of only one team, a lead moving to no team, staff in no team and a team member get 403; a lead of both teams moves it).
- 5 of 5 pass on main at 227adbc, so no builder lane has work from them.
- Full run on main at 227adbc: 1373 of 1382 passed. The one app failure is C-092 in testwriteredge's pagination edge test. The rest come from my run (retry base not passed to the suite) or from host load (latency, passes alone). Details are in `tasks/testwriter.needs.md`, "Run on main at 227adbc".
- `docs/TRACEABILITY.md` regenerated for spec v3 (it was still v2): 852 of 852 active clauses tested; `uncovered_at_most` and `retired_tags_at_most` stay 0.
- No twist-intake branch exists and spec v3 is still the newest, so spec-twist step 5 had nothing new; the twist 2 work is in the sections above.

## Session 18:00: spec-twist step 5 asked, no new twist on origin
- Asked to run spec-twist step 5 for a new twist. At 18:00 and after, origin has no `twist-intake` branch and main has no `docs/spec/SPEC-v4.md`. Spec v3 (Addendum B) is still the newest, and `trace_check.py` reports 852 of 852 active clauses tested with both ratchets at 0. With no intake yet, step 5 has nothing to rewrite.
- Gap closed: the 16:32 reading in ambiguities.md (team member DELETE checks a malformed body only after every access rule, events T3) had no conformance test. `team-members.test.ts` "C-052 C-555 C-632 C-636 C-628 C-629 removing a team member with a malformed JSON body ..." landed in 0e91d06. It passes on main, so no builder lane has work from it.
- Disputes closed in 7c320c7: `transfers.md` 1 and the C-039/C-040 entry in `triage.md` (`bodyFor` sends no body on GET or HEAD; both tests pass on main), and `money.md` C-396/C-778 (fixed by testwritersec in 48e6a1b).
