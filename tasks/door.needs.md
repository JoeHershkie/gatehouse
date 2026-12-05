# door: requests to the lead

No open requests.

## Resolved on main (kept for the record)
The csv-export conformance tests asserting the superseded C-471 header (retagged to C-827 by the testwriter in ec85960).
The ADR 0300 index row (docs/adr/README.md), the four readings in docs/spec/ambiguities.md (C-431 `imported` count, C-454/C-455 header, import and cover on a cancelled event, C-473 header quoting), the JSON 413 drain in src/app.ts (C-047), and the two triage notes (C-143, C-555).

Note for the lead, no change asked: src/app.ts strips NUL from query strings, so an attendee search `?q=Ad%00` searches for "Ad" and matches "Ada". The door lane keeps that contract and does not treat such a term as matching nobody. (Superseded on main by a031009: a NUL query value now matches nothing.)
