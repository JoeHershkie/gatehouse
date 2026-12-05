---
name: docs-pass
description: Refresh judge-facing docs from the code as it is now. Use at every checkpoint, after each spec twist, and before the final commit.
---
Docs describe what the code does today, and every claim points at the file or test that proves it. Read the code, never earlier docs, as the source.

1. `README.md`: what it is in two sentences; "Run it" (`docker compose up`, the URL, seeded credentials, one curl that works); a mermaid diagram; a table mapping each scoring axis (tests, security, load, architecture) to the evidence in the repo; "How this was built" linking `docs/HARNESS.md` and `transcripts/INDEX.md`. A reader should get the whole picture from the first screen.
2. `docs/ARCHITECTURE.md`: C4 context and container diagrams in mermaid, components with their one owner module, data model (generate the ER diagram from the schema), request flow for the hottest path, trade-offs linking ADRs.
3. `docs/SECURITY.md`: threat model table (asset, threat, control, test that proves the control). Generate it from the ledger's security clauses, the abuse and security tests, and the ADRs, so every row names its test.
4. `docs/LOAD.md`: the load test command, the machine, and the measured numbers pasted from the last run. No number without a run.
5. API reference: generated from the code (OpenAPI served at `/docs`), never handwritten.
6. `docs/SPEC-CHANGES.md` and `docs/adr/README.md`: confirm every twist and decision is listed.
7. Build `docs/DEMO.md` by running each command and capturing its real output with a script. Never type an output.
8. Run `DOCS_STRICT=1 python3 scripts/docs_check.py` and fix every finding. Then run the README's commands from a clean clone and paste nothing you did not see work. Start the stack with `docker compose up -d --wait`, never a foreground `docker compose up`, which does not return; wait only on long-running services, since `--wait` fails on a one-shot job nothing depends on.
Cut any sentence that does not help a judge score the repo. No adjectives about quality; show the evidence.
