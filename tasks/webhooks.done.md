# webhooks lane: done

Landed on main: 32bfd8c (registration with SSRF block, signed outbox delivery with leased retries, deliveries list), 5bf3001 (per-webhook in-order delivery, found by an end-to-end run: a cancellation's `event.cancelled` overtook its `order.refunded`).

Acceptance, checked against this worktree's stack built from main at 5bf3001 (`WEBHOOK_ALLOWED_HOSTS=host.docker.internal WEBHOOK_RETRY_BASE_SECONDS=1`):
- Every conformance test naming a Webhooks clause (C-484 to C-534) passes: webhooks, webhook-delivery, webhook-urls, expiry/webhook-retries, load/webhooks, event-cancel, refunds, waitlist, security/*, and expiry/restart with `CONFORMANCE_RESTART=1` (C-524).
- Still failing in those files, outside this lane: security/malformed C-555 (PATCH events accepts a non-object body), C-557 (check-in answers 400 for a 600-char code where the test wants 404), C-047/C-082 (the client gets EPIPE on a >1 MB body: the app shell closes before reading it). The webhook create route gives 400 for every non-object body and 413 for a >1 MB body on curl.
- `make verify` green on both lands; unit tests in tests/unit/webhooks (address classifier, URL check, pinned sender, signature) and 17 database tests in tests/db/webhooks.

Stubs: none. Open requests: tasks/webhooks.needs.md (ADR index row for 0350, DECISIONS.md lines, the unresolvable-host reading).
