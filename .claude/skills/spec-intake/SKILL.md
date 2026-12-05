---
name: spec-intake
description: Turn a spec (or a spec change) into the clause ledger that every test and plan traces to. Use the moment a spec or twist arrives, before any design or code.
---

# Spec intake

Run in a session started with `SPEC_ROLE=intake`. The hidden test suite is written from the spec, so the spec's own words are the only safe source. Never paraphrase a requirement into the ledger.

1. Save the spec byte for byte as `docs/spec/SPEC-v<N>.md` and copy it to `docs/spec/SPEC.md`. Never change either afterwards; a twist only appends to `SPEC.md` (`spec-twist` skill).
2. Split it into atomic clauses in `docs/spec/clauses.json`:
   `{ "spec_version": N, "uncovered_at_most": <active clause count>, "retired_tags_at_most": 0, "clauses": [{ "id": "C-001", "section": "3.2", "text": "<verbatim sentence or table row>", "aspect": "<optional: which part of a split sentence>", "kind": "behavior|error|constraint|nonfunctional|security|ops", "status": "active", "since": N }] }`
   - One clause is one thing a test could check. A sentence with "and", a list, a table, or a default value is several clauses.
   - Everything counts: status codes, field names and casing, formats, defaults, limits, ordering, error bodies, ports, env vars, the `docker compose up` rule, performance or security statements, examples (an example request and response is a clause).
   - A requirement whose text carries a value that may change (a range, a duration, a limit) is split from the route or behaviour clause, so a twist supersedes only the value clause and not every test of the route.
   - Verbatim fragments may repeat (two clauses can both read "returns 201"); the `section` field tells them apart. Clauses split from one sentence carry an `aspect` naming the part each one tests (`status`, `error code`, `field list`).
   - Ids never change meaning and are never reused.
   - `uncovered_at_most` starts at the number of active clauses, so the contract can land through `make verify` before any test exists. The testwriter lowers it with each land, to 0 at the end.
3. `make trace` runs `scripts/quote_check.py`, which fails on any clause whose text is not verbatim in SPEC.md and on clauses that share text and section without distinct aspects. Then a second pass by a fresh subagent that sees only SPEC.md and clauses.json gives two lists: every sentence of the spec no clause quotes, and every clause that holds more than one testable thing (atomicity). Fix until all checks pass and both lists are empty. If this session cannot spawn a subagent, start a new headless session with the same brief and only those files (`claude -p "<brief>"` in the repo); if that is not possible either, do the pass yourself against this step as a checklist and mark the result "not independent".
4. Ambiguities go in `docs/spec/ambiguities.md`: clause id, the readings, the reading chosen (the one a test author reading literally would pick), and why. Give Joey the list as questions to ask the organisers in the room. An answer becomes a clause with `"source": "organiser, <time>"`.
5. Write `docs/spec/contract.md`: the external interface exactly as the spec states it (routes, ports, payloads, auth, CLI). Only what the spec says; mark each line with its clause id. Test writers and builders both work from this file.
6. Run `python3 scripts/trace_check.py --write docs/TRACEABILITY.md`. It passes with every clause uncovered; that is the starting state.
