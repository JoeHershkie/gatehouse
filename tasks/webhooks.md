# Lane: webhooks

- Goal: webhook registration, signed asynchronous delivery with retries and exactly-once logical delivery, the deliveries list, and the SSRF block, as SPEC.md "Webhooks" states.
- Owns: `src/modules/webhooks/` `tests/unit/webhooks/` `tests/db/webhooks/`
- Reads: docs/spec/SPEC.md (Webhooks; Runtime contract env vars), docs/spec/contract.md (webhook and delivery attempt shapes, delivery body), src/shared/ (outbox.ts: other lanes enqueue into webhook_deliveries; config.ts webhookAllowedHosts and webhookRetryBaseSeconds; serialize.ts webhook/attempt), db/migrations/001_schema.sql (webhooks, webhook_deliveries, webhook_attempts).
- Acceptance: every conformance test naming a Webhooks clause passes; `make verify` green; unit tests for the address classifier (IPv4 and IPv6 loopback, private, link-local, unique-local, CGNAT, unspecified, IPv4-mapped IPv6, 169.254.169.254 and other metadata addresses) and for the signature.
- Out of scope: deciding when events fire (each lane enqueues its own); the outbox insert itself (src/shared/outbox.ts).
- Notes:
  - Routes: create (owner; secret returned only there), list (no secrets), delete, deliveries list (attempts, `status_code` null when no response).
  - URL rules at registration and at every delivery attempt: http or https only; resolve the host and refuse if any resolved address is blocked; connect to the address you checked (no second lookup, so DNS rebinding cannot swap it); never follow redirects; a hostname in `WEBHOOK_ALLOWED_HOSTS` (exact, case-insensitive) skips the address block.
  - Worker (`module.workers`): claims due `webhook_deliveries` rows with `FOR UPDATE SKIP LOCKED` and a lease (`locked_until`), so concurrent workers and restarts never double-send; 5 s timeout; non-2xx, redirect or no response is a failure; up to 5 attempts, waiting `WEBHOOK_RETRY_BASE_SECONDS * 2^(attempt-1)`; every attempt is a `webhook_attempts` row.
  - Headers `X-Gatehouse-Timestamp` (Unix seconds) and `X-Gatehouse-Signature: sha256=<hex HMAC-SHA256 of timestamp + "." + raw body>`. The body sent is exactly the stored payload, serialized once.
  - Delivery never runs inside an API request. Secrets never appear in logs or list responses.
- ADR: 0350-0399

## Follow-up T1 (lead, 12:08)
- Registration must accept a URL whose host does not resolve (201), per docs/spec/ambiguities.md; a host that resolves to any blocked address is still 400, and `WEBHOOK_ALLOWED_HOSTS` still exempts. Every delivery attempt resolves again and blocks as before: an unresolvable host is a failed attempt with `status_code` null, never a connection. Add a database or unit test for each half, and keep the DNS-rebinding guarantee (connect only to the address you checked). Same Owns.

## Follow-up T2 (lead, 12:13)
- C-143: staff calling an owner-only webhook route (create, list, delete, deliveries) get 403 `forbidden` even when the webhook id does not exist; check membership (404), then role (403), then the webhook's existence (404). See docs/spec/ambiguities.md, "Owner-only routes on a sub-resource".

## Follow-up T3 (from triage, 12:35): undo T2, 404 before 403 again
- SPEC.md: "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." Staff naming a webhook id that does not exist have two problems, so the answer is 404 (conformance C-052, and `orgs-members.test.ts` "C-132 staff managing webhooks get 403" expects 404 for staff on `DELETE /webhooks/{GHOST}`). Put the webhook lookup back before `requireOwner` on delete and deliveries; staff on a webhook that exists still get 403. The ambiguities.md entry "Owner-only routes on a sub-resource" is withdrawn. Update or remove the T2 tests to match. Same Owns.

## Twist 1 (Addendum A, teams; lead contract land)
- The lead moves `src/modules/webhooks/routes.ts` onto the policy in `src/shared/access.ts`: owners manage every webhook as before; a lead (staff who lead at least one team) creates webhooks that belong to them (`webhooks.lead_user_id`), lists, deletes and reads deliveries of their own only (another's is 404); anyone else 403. Fan-out is in `src/shared/outbox.ts` (lead): a lead's webhook gets a delivery only if its lead leads the event when the action commits. The worker is unchanged. Acceptance: C-604, C-651 to C-657, C-672, C-680 to C-683.
- Update (lead, 13:17): the contract is on main (69947e6, ADR 0005): `orgAccess`, `requireVisibleEvent`, `visibleEventsSql`, `ledEventsSql`, `requireRefundRight`, `requireOwnerOrLead`, `requireOrgOwner`, `managesTeam`, `mayCreateEventInTeam`, `mayMoveEvent` in `src/shared/access.ts`; `enqueueWebhookEvent` already takes the event id at every caller. To land Teams sooner, THIS LANE moves its own call sites listed above onto those functions (not the lead), with database tests through `addTeamMember`, `buildTeam`, `setEventTeam` in `src/shared/builders.ts`. `requireMember` and `requireOwner` stay until every lane has moved. Do this first, then any open follow-ups below it.

## Follow-up T4 (triage, 14:25; Gemini audit 14:15 item 7): loopback names that only resolve on some hosts
- `http://localhost.localdomain/hook` is 201: the name is not on the internal list, and in the container it does not resolve, so registration accepts it as unresolvable. On many hosts it resolves to 127.0.0.1. Add `localhost.localdomain` and the `.localdomain` suffix to the names refused at registration (400), and the other `/etc/hosts` loopback aliases (`ip6-localhost`, `ip6-loopback`) if absent. Unit test in tests/unit/webhooks.

## Follow-up T5 (triage, 16:05; Gemini audit 15:57 item 10; low): every trailing dot, and the special-use ranges
- `names.ts` strips one trailing dot (`replace(/\.$/, "")`), so `http://localhost../` misses the internal-name check, is unresolvable, and registers with 201. Strip every trailing dot (or refuse a host with an empty label) before the name checks.
- `address.ts` lets the documentation and other special-use IPv4 ranges through: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (RFC 5737), 198.18.0.0/15 (benchmarking), 100.64.0.0/10 (shared address space) and 240.0.0.0/4 (reserved), if any of them is missing; their IPv6 counterpart 2001:db8::/32 too. Refuse them at registration and delivery like a private address. Unit tests for each.

## Follow-up T6 (lead, 16:15): the holdout reports C-515 red at fe10598
- Reread C-515 and the delivery clauses (C-510 to C-520) in docs/spec/SPEC.md: any non-2xx, any redirect (3xx, never followed), and no complete response within 5 seconds are each a failed attempt with the retry schedule. Check that a receiver that sends headers fast and then stalls the body, or holds the connection open, still fails at 5 s, and that a 1xx or 3xx is a failure. Test each, with the test failing first if it finds a bug. Do not look for the holdout suite.
