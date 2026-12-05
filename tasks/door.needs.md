# door: requests to the lead

## Open
- For the testwriter (no lead change): `tests/conformance/csv-export.test.ts` still asserts the v1 header (`HEADER`, line 8) under the superseded C-471. Since the Twist 2 land the export follows C-827 (`ticket_id,email,name,ticket_type,seat,status,checked_in_at`), so six tests there fail by design until they are retagged and rewritten for C-827. No other door conformance file fails (79 of 85, the 6 are these).

## Resolved on main (kept for the record)
The ADR 0300 index row (docs/adr/README.md), the four readings in docs/spec/ambiguities.md (C-431 `imported` count, C-454/C-455 header, import and cover on a cancelled event, C-473 header quoting), the JSON 413 drain in src/app.ts (C-047), and the two triage notes (C-143, C-555).

Note for the lead, no change asked: src/app.ts strips NUL from query strings, so an attendee search `?q=Ad%00` searches for "Ad" and matches "Ada". The door lane keeps that contract and does not treat such a term as matching nobody. (Superseded on main by a031009: a NUL query value now matches nothing.)
