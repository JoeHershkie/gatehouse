# webhooks lane: done

Landed on main: 32bfd8c (registration with SSRF block, signed outbox delivery with leased retries, deliveries list), 5bf3001 (per-webhook in-order delivery), 845f4a6 (follow-up T2, since reverted by the lead in da86f7e), 9acc1d0 (follow-up T1: an unresolvable host is 201 at registration and a failed attempt with `status_code` null at delivery; an unresolvable name that marks itself internal is still 400, ADR 0351), b0a4f90 (an unresolvable lookalike of an allowed host is 400, C-533), 99acd7b (follow-up T3 tests: staff on an unknown webhook get 404), and the refusal-message commit after it.

Acceptance, checked against this worktree's stack built from main after 99acd7b (`WEBHOOK_ALLOWED_HOSTS=host.docker.internal WEBHOOK_RETRY_BASE_SECONDS=1`):
- Full conformance suite (`npm run test:conformance`): every test passes except C-530 "a host that does not resolve is rejected with 400 at registration", which asserts the reading the organisers' 12:11 answer replaced. Dispute: docs/spec-disputes/webhooks.md.
- expiry/restart.test.ts with `CONFORMANCE_RESTART=1`: C-524 and C-017 pass.
- curl on the stack: unresolvable `.invalid` host 201; `metadata.google.internal`, `127.0.0.1.nip.io`, `host.docker.internal.evil.invalid`, `10.0.0.1` 400; `ftp://` 400; owner on an unknown webhook 404 for delete and deliveries; no secret in the list or the app log.
- `make verify` green on every land; unit tests in tests/unit/webhooks (address classifier, names, URL check, pinned sender, signature) and 19 database tests in tests/db/webhooks.

Stubs: none. Open requests: tasks/webhooks.needs.md items 4 to 6 (ADR row 0351 is already in the index; DECISIONS.md line; C-530 dispute).
