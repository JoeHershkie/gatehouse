# 0353. Webhook targets: special-use address ranges are blocked, and host names are canonicalised before the name rules

## Status
Accepted, 2026-12-05 16:20. Trigger: security review (Gemini audit 15:57, item 10; triage follow-up T5). Supersedes the "Documentation ranges are not blocked" sentence of [0350](0350-webhooks-delivery-and-ssrf.md).

## Context
The spec rejects "URLs whose host resolves to any loopback, private, link-local or cloud metadata address ... both when registering and at delivery time." ADR 0350 let the documentation ranges through because nothing public lives there. The audit pointed out that they are not globally reachable either: on a network that routes them internally (lab or benchmarking networks, some container setups) they reach private services, so they are no safer than RFC 1918. The audit also found that `http://localhost../` skipped the internal-name check: the check stripped one trailing dot, the name then failed to resolve, and an unresolvable name is accepted at registration (ADR 0351).

## Decision
- Blocked at registration and at every delivery attempt, like a private address: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (RFC 5737 documentation), 198.18.0.0/15 (benchmarking), 100.64.0.0/10 (shared address space), 240.0.0.0/4 (reserved), and in IPv6 2001:db8::/32 and 3fff::/20 (documentation) and 2001:2::/48 (benchmarking). An IPv4 address embedded in an IPv6 one is judged as IPv4, so `::ffff:203.0.113.10` and the 6to4 form are blocked too.
- A URL whose host has an empty label (`localhost..`, `a..b`, `.localhost`) is not a valid host name and is 400 `validation_error`. One trailing dot (`example.com.`) is still a valid fully qualified name.
- The name rules (internal names, allowlist lookalikes) compare the lower-cased host with every trailing dot removed.

## Alternatives rejected
- Keep the documentation ranges open as "public literals" for tests: no conformance test uses them, and a hidden security test is likelier to probe them than to need them.
- Strip trailing dots and keep accepting empty labels: the stored URL would still name a host no resolver accepts, and a second parser could read it differently.

## Consequences
A test that registers a documentation literal such as `http://203.0.113.10/` as a harmless public target now gets 400; a made-up unresolvable name (`*.invalid`) is the way to register a webhook that is never delivered. If the organisers say documentation addresses must be accepted, the change is the six range lines in `src/modules/webhooks/address.ts`.

## Held by
`tests/unit/webhooks/address.test.ts`, `tests/unit/webhooks/target.test.ts`, `tests/unit/webhooks/names.test.ts`.
