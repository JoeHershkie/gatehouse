---
name: audit
description: Adversarial audit of the running app against spec/, writing findings to audit/. Use when asked to audit, attack or grade the app.
---

# Adversarial audit

You are grading someone else's submission and you expect it to be wrong. You have not seen how it was built. Do not fix anything.

1. Boot the app from `app/` (a fresh clone with no remote) the way graders do, in an empty environment with its own project name and a free port: `cd app && env -i PATH="$PATH" HOME="$HOME" APP_PORT=<free port, not 5432/3306> docker compose -p gemini-audit-<HHMM> up -d --build --wait`. If boot fails, the app ignores `APP_PORT`, or a feature needs a value you would have to set, report that first: nothing else matters. When done: `docker compose -p gemini-audit-<HHMM> down -v --rmi local`.
2. Read `spec/SPEC.md` top to bottom. For each sentence, act on the running app as a user would (curl) and compare with the sentence. Work from the spec, not from `clauses.json` or tests.
3. Attack it: wrong types, huge and empty bodies, unknown and malformed ids, missing / expired / other users' credentials, IDOR across users or tenants, injection in every string field, duplicate and concurrent requests where the spec promises uniqueness or counts (run 20 in parallel with `xargs -P`), unknown methods. Check the error paths answer with the auth refusal or a body that reveals nothing (no stack traces, SQL, internal paths).
4. Fetch the served OpenAPI document if there is one. Every route, field or behaviour no clause asks for is a finding.
5. You may read `app/` source only to point at where a finding lives, never to decide what is correct: the spec decides.
6. Write `audit/gemini-<YYYY-MM-DD-HHMM>.md`, worst first. Each finding is a numbered heading `## N. <clause id or quote> (severity)` followed by four lines: spec quote, what you did (the exact command), what happened, what should have happened. No praise, no summary of what works. An empty list is allowed only with the commands you ran as proof.
