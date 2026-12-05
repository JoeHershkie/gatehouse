# webhooks lane: done

## Follow-up T6 (C-515: stalled bodies, held connections, 1xx and 3xx)
Landed on main: 7c6abda (send), e2f107c (worker fairness).
- 7c6abda: an attempt counts only once the whole response has arrived inside the 5 s budget. Headers followed by a stalled or never-ending body, a held-open connection, a 1xx with nothing after it, a 101 upgrade and a close mid-body are each a failed attempt with `status_code` null. 301 to 308 are recorded with their status and never followed. Only a complete 2xx is delivered. Unit tests in tests/unit/webhooks/send.test.ts failed before the fix.
- e2f107c: the C-519/C-520 retry-schedule test failed on this stack while other webhook files ran alongside it ("wait after attempt 3 was 10.17 s, expected 4 s"). Cause: the worker claimed batches of up to 16 rows from one webhook and counted every row as a busy slot until the whole batch finished, so a backlog on one receiver held back another webhook's due retry by 6 s. Now a claim takes only the oldest due row of each idle webhook, oldest first, with a 20 s lease. Each webhook in flight is one of 16 slots, and its sender continues with that webhook's later rows (by `seq`) for up to 10 sends. Delivery order per webhook is unchanged. A database test ("a webhook's backlog never holds back another webhook's due delivery") failed before the change. ADR 0350 updated.

Checked on this worktree's stack built from e2f107c (`WEBHOOK_ALLOWED_HOSTS=host.docker.internal WEBHOOK_RETRY_BASE_SECONDS=1`):
- The 27 conformance files that mention webhooks all pass, retry gaps included (measured 1.08 s and 2.09 s for 1 s and 2 s waits). `CONFORMANCE_RESTART=1` restart.test.ts passes.
- Full suite: 1424 tests, 0 failures, 28 skipped (env-gated expiry, restart and token-lifetime tests).
- curl: create 201, metadata address, `ftp://`, an unknown event type and bad JSON are 400, anonymous 401, list and deliveries 200, unknown webhook 404, delete 204 then 404. No `whsec_` and no error lines in the app log.

Stubs: none. Open requests: none new.

## Follow-up T5 (every trailing dot, special-use ranges)
Landed on main: 3fd3c54 (with 1184ac5).
- Host names: the name rules now strip every trailing dot (`localhost..` is internal). A URL whose host has an empty label (`localhost..`, `localhost.../x`, `a..b`, `.localhost`) does not parse and is 400 `validation_error`. One trailing dot (`example.com.`) is still accepted.
- Blocked at registration and at every delivery attempt: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 198.18.0.0/15 (now labelled benchmarking), 2001:db8::/32, 3fff::/20, 2001:2::/48. 100.64.0.0/10 and 240.0.0.0/4 were already blocked and now have unit tests. Embedded forms (`::ffff:203.0.113.10`, 6to4, `203.0.113.10.nip.io`, `2001-db8--1.sslip.io`) are blocked as well.
- ADR 0353 records the change; the matching sentence in ADR 0350 points to it. The unit tests (address, names, target) failed before each fix.

Checked on this worktree's stack built from 3fd3c54 (`WEBHOOK_ALLOWED_HOSTS=host.docker.internal WEBHOOK_RETRY_BASE_SECONDS=1`):
- curl: the four empty-label URLs and the nine special-use literals and names are 400 `validation_error`; `example.com.`, `example.com`, `8.8.8.8` and `no-such-host-gatehouse.invalid` stay 201; anonymous 401. No `whsec_` and no error lines in the app log.
- The 24 conformance files that mention webhooks: 432 tests, 430 pass, 0 fail, 2 skipped (the restart tests, which need their own run). `CONFORMANCE_RESTART=1` restart.test.ts: 2/2 pass (C-524, C-017).
- Full suite: 1290 tests, 8 failures, 20 skipped. None of the failures is on a Webhooks clause. The five p95 latency checks (C-535, C-536) measured 534 to 716 ms; they ran at `--test-concurrency=8` on a Mac shared with other lanes' stacks. C-039 and C-040 (Addendum B 401 routes) fail inside the test's own fetch (GET with a body; dispute already filed). C-556/C-693 (promo-code injection) fails with `Cannot read properties of undefined (reading 'every')` at addendum-b.test.ts:151.

Stubs: none. Open requests: tasks/webhooks.needs.md items 8 (ADR index row for 0353) and 9 (DECISIONS.md "Which addresses are blocked" row is now out of date).

## Follow-up T4 (loopback aliases)
Landed on main: e8594ad. `localhost.localdomain`, any `*.localdomain` / `*.localdomain6`, `localhost6`, `ip6-localhost` and `ip6-loopback` (any case, trailing dot) are now 400 at registration even when they do not resolve in the container. Names that only contain an alias as a label of a public domain (`ip6-localhost.example.com`) are unaffected. Unit tests in tests/unit/webhooks/names.test.ts failed before the fix. ADR 0351 lists the aliases.

Checked on this worktree's stack built from e8594ad (`WEBHOOK_ALLOWED_HOSTS=host.docker.internal WEBHOOK_RETRY_BASE_SECONDS=1`):
- curl: the six alias forms are 400 `validation_error`, `no-such-host-gatehouse.invalid` and `example.com` stay 201, `ftp://` 400, anonymous 401; no `whsec_` and no error lines in the app log.
- Webhook conformance files (webhooks, webhook-urls, webhook-delivery, team-webhooks, orgs-members, security/routes, security/secrets, expiry/webhook-retries, load/webhooks, event-cancel, refunds, waitlist): 233 pass, 0 fail, none skipped.
- Full suite: 944 tests, 0 failures, 14 skipped (order-expiry hold and restart env gates). `CONFORMANCE_RESTART=1` restart.test.ts: 2/2 pass (C-524, C-017).

Stubs: none.

## Twist 1 (Addendum A, teams)
Landed on main: d59fb97. The webhook routes decide through `orgAccess` and `requireOwnerOrLead`. Owners manage every webhook and create org-wide ones (`lead_user_id` null, also when the owner leads teams). A staff lead creates webhooks that belong to them, and lists, deletes and reads deliveries of their own only; another user's webhook is 404 to them. Anyone who leads no team (team member, staff in no team, former lead) gets 403, after a 404 for an unknown webhook id. Ownership is a SQL condition in every query. Lead list cursors are bound to the lead's own list. ADR 0352. Fan-out stays in `src/shared/outbox.ts`; the worker is unchanged. This lane no longer calls `requireMember` or `requireOwner`.

Acceptance, checked on this worktree's stack built from main after cb5c244 (`WEBHOOK_ALLOWED_HOSTS=host.docker.internal WEBHOOK_RETRY_BASE_SECONDS=1`):
- team-webhooks, webhooks, orgs-members and security/routes conformance files: 98 pass, 0 fail, none skipped (C-604, C-651 to C-657, C-672, C-680 to C-683).
- Full suite: 944 tests, 1 failure, 14 skipped (expiry/restart/token-lifetime env gates). The failure is "C-049 C-452 C-453 C-556 injection strings in ?q= and ?org= return nothing extra and never 5xx" (`q=a b matched 1`), outside this lane; that file passes 9/9 run alone, so it looks like another concurrent test's event text matching the search.
- `CONFORMANCE_RESTART=1` expiry/restart.test.ts: C-524 and C-017 pass.
- curl on the stack: owner/lead create 201, member and plain staff 403 (also with a bad body), lead with a metadata URL 400, lead list shows only their own, owner list shows all, lead on another lead's webhook 404 for delete and deliveries, plain staff 403 on an existing webhook and 404 on an unknown one, anonymous 401. No `whsec_` secret and no errors in the app log.
- `make verify` green on the land; 24 database tests in tests/db/webhooks (5 new for teams).

Earlier work (v1 and follow-ups T1 to T3): 32bfd8c, 5bf3001, 9acc1d0, b0a4f90, 99acd7b. The C-530 dispute is resolved by the testwriter.

Stubs: none. Open requests: tasks/webhooks.needs.md item 7 (ADR index row for 0352).
