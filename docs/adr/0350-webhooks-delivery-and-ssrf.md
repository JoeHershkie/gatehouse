# 0350. Webhook delivery from a leased outbox, pinned to the checked address

## Status
Accepted, 2026-12-05. Trigger: initial spec.

## Context
"Every triggering action produces exactly one logical delivery per subscribed webhook, even under concurrency and across a restart of the app", and "URLs whose host resolves to any loopback, private, link-local or cloud metadata address are rejected with 400, both when registering and at delivery time." A check followed by a second DNS lookup at connect time lets a rebinding host pass the check and then reach an internal address.

## Decision
- Each trigger inserts one `webhook_deliveries` row per subscribed webhook in its own transaction (`src/shared/outbox.ts`), unique on `(webhook_id, event_id)`. The payload `id` is that event id, so every retry carries it.
- An in-process worker claims due rows with `FOR NO KEY UPDATE SKIP LOCKED` and a lease (`locked_until`), sends to up to 16 webhooks at once but one at a time per webhook, in enqueue order (so a cancellation's `order.refunded` events arrive before its `event.cancelled`). A claim takes only the oldest due row of each webhook that has no send in flight, oldest due first, with a 20 s lease; the sender then claims that webhook's next row (by `seq`, never the one it just sent) for up to 10 sends before it gives the slot back. So a webhook with a backlog never holds back another webhook's due retry, which the fixed retry schedule needs when one receiver is busy. The worker records each attempt in the same transaction that advances the row, fenced on the attempt count, so two workers never record the same attempt. Shutdown waits for in-flight sends.
- Each attempt re-parses the URL, resolves the host once, refuses if any address is blocked (unless the hostname is in `WEBHOOK_ALLOWED_HOSTS`, exact and case-insensitive), and connects to the address it checked through a pinned `lookup`. Redirects are never followed; non-2xx, a redirect, or no response in 5 s is a failure with `status_code` null when there was no response. After failure `n` the next attempt waits `WEBHOOK_RETRY_BASE_SECONDS * 2^(n-1)`; after attempt 5 the row is `failed`.
- Blocked: unspecified, loopback, RFC 1918, CGNAT, link-local, known metadata addresses (AWS, ECS, Alibaba, Oracle, AWS IPv6), IPv6 unique-local and site-local, multicast, reserved ranges, and any IPv4 embedded in IPv4-mapped, IPv4-compatible, NAT64 or 6to4 IPv6. Documentation, benchmarking and the other special-use ranges are blocked too (superseded by [0353](0353-webhooks-special-use-ranges.md)).
- The body is the stored payload serialized once per attempt; the signature is `sha256=` hex HMAC-SHA256 of `timestamp + "." + body` keyed with the secret.
- A registration URL whose host does not resolve is accepted, unless its name marks it internal (superseded by [0351](0351-webhooks-unresolvable-hosts.md)). The stored URL is the string the owner sent.

## Alternatives rejected
- Delivering from the API request or an in-memory queue: slows the request and loses events on restart.
- A second lookup by the HTTP client: open to DNS rebinding.
- Blocking only at registration: a host can re-point to an internal address later.

## Consequences
A send cut off by a hard kill is retried after the lease, so a receiver may see the same `id` twice; the `id` is the deduplication key. Delivery latency is the 200 ms poll interval.

## Held by
`tests/unit/webhooks/address.test.ts`, `tests/unit/webhooks/target.test.ts`, `tests/unit/webhooks/send.test.ts`, `tests/unit/webhooks/signature.test.ts`, `tests/db/webhooks/webhooks.test.ts`.
