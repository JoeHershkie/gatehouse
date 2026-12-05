# Lane: testwriteredge

- Goal: an edge-case sweep of the black-box suite, aimed at the literal tests an outside grader writes from docs/spec/SPEC.md (spec, Addendum A and Addendum B).
- Owns: `tests/conformance/edge/` and new files in `docs/spec-disputes/`
- Reads: docs/spec/ (SPEC.md, clauses.json, contract.md, ambiguities.md) and the existing tests/conformance/ helpers (import them, do not edit them); to run the suite only: Makefile, docker-compose.yml, package.json, tsconfig.json, eslint.config.js. Never src/, db/, builder task files or any holdout folder.
- Runs beside lanes testwriter (the rest of tests/conformance/) and testwritersec (tests/conformance/tenancy/). Same runner and conventions as tasks/testwriter.md: node:test, titles start with existing clause ids, base URL from CONFORMANCE_BASE_URL then BASE_URL then http://localhost:8080, every test makes its own users and orgs. Do not add clauses or change clauses.json.
- A new test that fails means the app is wrong: never relax the assertion. Record each failure (clause ids, request, expected, got) in tasks/testwriteredge.needs.md for the lead. Only a test that contradicts the spec text goes to docs/spec-disputes/.
- Acceptance: the sweep below is covered, read against the existing suite so nothing is duplicated; `make verify` green.
- ADR: none (tests only)

## Sweep (lead, 16:20)
- Error precedence on every route: 401, 404, 403, 400, 409 (SPEC.md and docs/spec/ambiguities.md), each adjacent pair with both conditions set up at once. Ids in a request body follow the reading in ambiguities.md (testwritersec N3); test that every route applies it the same way.
- Order creation 409 order from Pierre's D5 answer is testwriter T4: skip it here.
- Boundary values: 0, 1, -1, max_per_order and max_per_order + 1, quantity limits, every max length and max + 1 in the spec, empty strings, whitespace-only, unicode (multi-byte, combining marks, emoji) in names and titles, integers sent as strings or floats, extra unknown fields, wrong JSON types.
- Pagination on every list route: default and maximum limit, limit 0, over the max, negative, non-integer, cursor or offset past the end, a stable order across pages with ties, no duplicates or gaps.
- Emails compared ignoring case everywhere the spec says so: register, login, member add, transfers `to_email`, attendee search, CSV import.
- Expired holds: an expired pending order frees its tickets, seats and promo redemption; paying or cancelling it after expiry gets the spec's error; a new order can take what it freed. Use the short-hold stack as tests/conformance/expiry/ does, in tests/conformance/edge/expiry/.
- Addendum B edges: promo percent 0 and 100, fixed discount above the price (floors at 0), rounding of fee and tax at every bps boundary, `total_cents` 0 orders, a code on a type it does not cover, mixed seated and unseated lines, seat labels in other cases and duplicated in one order, transfer to yourself, to an unregistered email, the transfer limit exactly, a transfer of a checked-in or void ticket.
