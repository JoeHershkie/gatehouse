# webhooks lane: done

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
