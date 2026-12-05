# testwriter: done (twist 2, Addendum B)

Acceptance for spec-twist step 5 holds on lane-testwriter, rebased onto main at 243eeb5:
- `python3 scripts/trace_check.py`: 852 of 852 active clauses tested; `uncovered_at_most` 0 and `retired_tags_at_most` 0 in `docs/spec/clauses.json` (191 and 33 at intake).
- New tests for every clause C-684 to C-874 (promo codes, fees and tax, seats, transfers, the webhook type and error codes), with `load/` races and `expiry/` waits, and `security/addendum-b.test.ts` for the new routes and fields.
- Superseded tags rewritten: the twist-1 role cells in `tests/conformance/tenancy/` (C-117 to C-497 to C-668 to C-683) and the twist-2 money and export tags (C-380, C-396, C-401, C-419, C-471, C-571 to C-776, C-778, C-781, C-764, C-765, C-827). Exact three-key summary comparisons and the export column list were rechecked against v3.
- Full run against main with the Addendum B contract: 1012 passed, 146 failed, 3 skipped. Every failing test names an Addendum B clause; every v1 and v2 test passes. Failing clause ids and counts per area are in `tasks/testwriter.needs.md`, "Twist 2 run", for lane orders and the other Addendum B lanes.
- Readings the new tests assume are in `tasks/testwriter.needs.md`, "Twist 2".
- Not done here: the caller x route code-visibility matrix and the promo-route Addendum A matrix belong to testwritersec (`tasks/testwritersec.md`, "Twist 2"); this suite has only the basics.
