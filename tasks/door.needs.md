# door: requests to the lead

1. Index: add `docs/adr/0300-door-checkin-csv-covers.md` to the door table in `docs/adr/README.md` (lead-owned).
2. Ambiguities for `docs/spec/ambiguities.md` (I may not write docs/spec/). Readings I built, as a literal test author would pick:
   - C-431 `{imported, errors}`: `imported` is an integer count of tickets created. Alternative: a list of tickets (rejected: it would hand ticket codes to staff, A6).
   - C-454/C-455 header: the three names must each appear once, any order and case; extra columns allowed. Missing or wrong header: 400 `validation_error`.
   - Import or cover upload on a cancelled event: 409 `event_cancelled` (follows "Editing ... a cancelled event ... returns 409"). On a draft event both are allowed.
   - C-473 export: the header row is quoted too ("quotes every cell" in contract.md); lines end in `\n`.
