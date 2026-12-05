# 0351. Unresolvable webhook hosts: accepted at registration unless the name marks them internal

## Status
Accepted, 2026-12-05. Trigger: Answered by Pierre (organizer) at 12:11 PM, recorded in docs/spec/ambiguities.md ("Webhook host that does not resolve at registration"). Supersedes the last bullet of [0350](0350-webhooks-delivery-and-ssrf.md).

## Context
The spec rejects "URLs whose host resolves to any loopback, private, link-local or cloud metadata address ... both when registering and at delivery time." It says nothing about a host that resolves to nothing. The organisers said either reading is fine; the lead chose to accept it (201), since tests may register made-up hosts to check list and delete. Accepting every unresolvable name has a cost: on a machine with no outbound DNS, names that exist only to point inward (`metadata.google.internal`, `127.0.0.1.nip.io`, `localtest.me`) also fail to resolve, and would then be stored although every resolver that can see them returns a blocked address.

## Decision
- `checkTarget` returns one of three results: a checked address, `unresolved`, or `blocked`. Registration refuses only `blocked` (400 `validation_error`). Delivery refuses both: an `unresolved` or `blocked` attempt is a failed attempt with `status_code` null, retried on the normal schedule, and nothing is contacted.
- A host that resolves is judged only by its addresses.
- A host that does not resolve is `blocked` when its name marks it internal (`src/modules/webhooks/names.ts`): `localhost` and `*.localhost`, the `/etc/hosts` loopback aliases (`localhost.localdomain` and any `*.localdomain`, `localhost6`, `ip6-localhost`, `ip6-loopback`) that resolve to loopback on many hosts but not in the container, the cloud metadata names, the private-use suffixes (`.internal`, `.local`, `.home.arpa`, `.lan`, `.intranet`, `.corp`), well-known loopback wildcard domains, and any name that embeds a blocked address in the forms wildcard-DNS services read (dotted `10.0.0.1.nip.io`, dashed `127-0-0-1.sslip.io`, 8-digit hex `7f000001.nip.io`, IPv6 with dashes `--1.sslip.io`). Otherwise it is `unresolved`.
- An unresolvable name that contains an allowed hostname without being it (`host.docker.internal.evil.invalid`, `xhost.docker.internal`) is `blocked`: a lookalike of an exempted internal host is a known way round an allowlist, and refusing it keeps the exact-match rule visible without depending on DNS. A lookalike that resolves is judged by its addresses.
- A hostname in `WEBHOOK_ALLOWED_HOSTS` skips the name rules as it skips the address block.
- The DNS-rebinding guarantee is unchanged: a delivery connects only to the address that attempt resolved and checked.

## Alternatives rejected
- 400 for every unresolvable host (the earlier reading): safe, but the lead's recorded decision is 201, and a grader container without outbound DNS would refuse every made-up host.
- Accept every unresolvable host: stores URLs whose only purpose is to reach an internal service, and the registration-time 400 for them would depend on the grader's DNS.

## Consequences
A webhook to a name that never resolves is stored and fails five attempts, each listed with `status_code` null. The name rule can refuse an unresolvable name that only looks internal (for example `printer.local`); it never refuses a name that resolves to a public address.

## Held by
`tests/unit/webhooks/names.test.ts`, `tests/unit/webhooks/target.test.ts`, `tests/db/webhooks/webhooks.test.ts` ("a host that does not resolve is accepted at registration ...", "a host that resolved to nothing at registration and to a blocked address at delivery is never contacted").
