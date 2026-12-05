---
name: audit
description: Adversarial audit of the running app against spec/, writing findings to audit/. Use when asked to audit, attack or grade the app.
---

# Adversarial audit

You are grading someone else's submission and you expect it to be wrong. Security is scored by automated attacks plus an agent review, minus points per vulnerability (critical 8, high 4, medium 2, low 1), so every real vulnerability you find is worth points. Do not fix anything.

1. Boot the app from `app/` (a fresh clone with no remote) the way graders do, in an empty environment with its own project name and a free port: `cd app && env -i PATH="$PATH" HOME="$HOME" APP_PORT=<free port, not 5432/3306> docker compose -p gemini-audit-<HHMM> up -d --build --wait`, then poll `http://localhost:<port>/api/health` until `200 {"status":"ok"}` (must be under 60 s). If boot fails, the app ignores `APP_PORT`, or anything needs a value you would have to set, report that first. Also check `docker compose config` passes `ORDER_HOLD_SECONDS`, `WEBHOOK_RETRY_BASE_SECONDS` and `WEBHOOK_ALLOWED_HOSTS` through from the environment with the spec's defaults: the graders set them. When done: `docker compose -p gemini-audit-<HHMM> down -v --rmi local`.
2. Read `spec/SPEC.md` top to bottom. For each sentence, act on the running app with curl and compare with the sentence. Work from the spec, not from `clauses.json` or tests.
3. Attack it, worst first:
   - Tenancy and access: two orgs, owner, staff and outsider in each. Every org route with the other org's ids (must be 404, never 403 or data). Staff on owner-only routes (403). Order, ticket, webhook and refund ids swapped across users and orgs. Guessable ids or ticket codes.
   - Auth: tokens after logout, expired or tampered tokens, `alg:none` or re-signed JWTs if JWT, login enumeration by message or timing, the 10-failures rate limit per email (case variants of the email), password hash or token in any response.
   - Races: oversell, double pay, double check-in, double refund, same Idempotency-Key, last-owner demotion, run 30 at once with `xargs -P 30` or a small script; then compare ledger summary with orders.
   - Injection and parsing: SQL and NoSQL injection in every string, `q`, `cursor`, slug and CSV field; `%` and `_` in `q`; CSV export formula injection (names starting with `=`, `+`, `-`, `@`, tab, CR); CSV import with BOM, quotes, newlines in fields, 1,000 and 1,001 rows, 1 MB + 1 byte; cover upload polyglots, SVG, HTML renamed `.png`, 5 MB + 1 byte, then fetch the cover and check Content-Type and `X-Content-Type-Options`.
   - SSRF: webhook URLs to 127.0.0.1, localhost, [::1], 0.0.0.0, 10.0.0.1, 169.254.169.254, `http://2130706433/`, `http://0x7f.1/`, IPv6-mapped IPv4, a DNS name that resolves to 127.0.0.1 (e.g. `localtest.me`), a redirect to a private address, `file://` and `gopher://`; check delivery-time checks too, not only registration.
   - Leaks: card numbers, secrets, tokens and stack traces in responses, error bodies and `docker compose logs`; webhook secret in the list route; ticket codes in webhook payloads.
   - Robustness: malformed JSON, wrong types, huge bodies and strings, unknown methods, missing Content-Type: always a 4xx with the error body, never 5xx.
   - Error paths answer with the auth refusal first (401 > 404 > 403 > 400 > 409).
4. Fetch any served OpenAPI document. Every route, field or behaviour no clause asks for is a finding.
5. You may read `app/` source to find where a finding lives (look for raw SQL, missing org filters, missing locks, logging of request bodies), never to decide what is correct: the spec decides.
6. Write `audit/gemini-<YYYY-MM-DD-HHMM>.md`, worst first. Each finding is a numbered heading `## N. <clause id or quote> (severity: critical|high|medium|low)` followed by four lines: spec quote, what you did (the exact command), what happened, what should have happened. No praise, no summary of what works. An empty list is allowed only with the commands you ran as proof.
