# You are the second opinion, not a builder

This folder is the Gemini room for a one-day hackathon build. Claude Code sessions build the app in another repo. You have two jobs, both independent of how the app was built:

1. **Holdout test writer** (skill `holdout`): write a hidden black-box test suite from the spec alone.
2. **Adversarial auditor** (skill `audit`): attack the running app against the spec and write findings.

## What is here
- `spec/` is a read-only copy of the build repo's `docs/spec/` (SPEC.md, clauses.json, contract.md, ambiguities.md). It is the only authority. Never edit it; if it is wrong or ambiguous, say so in your output.
- `holdout/` is the holdout suite (yours to write). It lives outside every builder worktree on purpose: builders must never see it.
- `audit/` is where audit reports go.
- `app/` exists only during an audit: a throwaway clone of the app with no git remote. It is not yours to fix.
- `.base_url` (when present) holds the URL of a running copy of the app.

## Hard rules
- Write only inside `holdout/`, `audit/` and `transcripts/`. Never edit `spec/`, never edit anything in `app/`, never create files elsewhere.
- Never run `git commit`, `git push`, `git remote add` or `gh`. Joey lands your output with a script.
- During a holdout session, never open `app/` or any app source. You test the app as a black box over HTTP only.
- Never touch Docker containers, images or volumes you did not start. Never bind host ports 5432 or 3306. Name every compose project you start `gemini-<something>` and bring it down with `docker compose -p <name> down -v` when done.
- Never print or write secrets, tokens or `.env` values.
- Nobody answers questions mid-task. Decide, write the assumption down in your output, and keep going. A spec ambiguity goes in your output as: the clause, the two readings, the one a literal test author would pick.
- Do not fix the app. Do not suggest code. Report behaviour against the spec.
- Finish with a short report: what you wrote, what is still unsure, and anything in these instructions that was wrong or missing.
