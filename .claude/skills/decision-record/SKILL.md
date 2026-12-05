---
name: decision-record
description: Write an ADR. Use when choosing a framework, datastore, schema shape, auth scheme, concurrency or caching approach, when a spec twist changes the design, or when rejecting an obvious alternative.
---
0. Every judgment call where the spec is silent (an ambiguity reading, a default, an error code the spec does not name) also gets one line in root `DECISIONS.md`, which the spec requires: the question, the choice, one-line reason, and the ADR link if there is one. Lanes append their lines to `tasks/<lane>.needs.md` for the lead, who owns `DECISIONS.md`. A small call needs only the DECISIONS.md line; a design choice also gets the ADR below.
1. Copy `docs/adr/0000-template.md` to `docs/adr/NNNN-short-slug.md` with the next number. A lane names its records `docs/adr/NNNN-<lane>-short-slug.md`, which it owns, and takes numbers only from the range on the ADR line of its task file.
2. Fill every section in under 150 words total, not counting headings and the Status line. Quote the spec line or twist that forced the choice. Name at least one rejected alternative and the real reason.
3. "Held by" must name a test, type, constraint or lint rule that exists. If nothing holds the decision yet, write the check first.
4. Add a row to the lane's table in `docs/adr/README.md`. Only the lead edits the index; it adds a lane's records on its next land.
5. For a spec twist, also add an entry to `docs/SPEC-CHANGES.md`: what changed, which files moved, which tests were added, the commit.
6. Run `python3 scripts/docs_check.py`.
Never rewrite an accepted ADR. A correction that keeps the decision is a dated line under Status, `Amended YYYY-MM-DD HH:MM: what changed`. A changed decision supersedes it with a new one and sets the old status to "Superseded by NNNN".
