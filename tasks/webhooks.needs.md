# webhooks lane: requests to the lead

1. **ADR index row.** Please add to `docs/adr/README.md` (webhooks table): `| [0350](0350-webhooks-delivery-and-ssrf.md) | Webhook delivery from a leased outbox, pinned to the checked address | initial spec | tests/db/webhooks/webhooks.test.ts, tests/unit/webhooks/ |`. docs_check warns until it is there.
2. **DECISIONS.md lines** (lead-owned), for the judges:
   - Webhook `events` duplicates are accepted and stored once, in first-seen order; the stored `url` is the string sent.
   - URLs with credentials (`http://user:pw@host/`) are 400.
   - An attempt refused at delivery time by the address block is recorded as a failed attempt with `status_code: null` and retried on the normal schedule.
   - Documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32) are not blocked; everything not globally reachable that could reach an internal service is (ADR 0350).
3. **Unresolvable hosts (answered 12:11, done).** Follow-up T1 landed: an unresolvable host is 201 at registration and a failed attempt at delivery. To keep the registration-time 400 for inward-pointing names independent of the grader's DNS, an unresolvable name that marks itself internal (`metadata.google.internal`, `*.nip.io` embedding a blocked address, `localhost`, `.internal`) is still 400 (ADR 0351).
4. **ADR index row for 0351.** Please add to `docs/adr/README.md` (webhooks table): `| [0351](0351-webhooks-unresolvable-hosts.md) | Unresolvable webhook hosts: accepted at registration unless the name marks them internal | organiser answer 12:11 | tests/unit/webhooks/names.test.ts, tests/unit/webhooks/target.test.ts, tests/db/webhooks/webhooks.test.ts |`.
5. **DECISIONS.md line** to replace the old reading if present: "A webhook host that does not resolve is accepted at registration (unless its name marks it internal) and every delivery attempt to it fails with `status_code` null."
6. **Conformance C-530 is stale** against the 12:11 answer; dispute filed in `docs/spec-disputes/webhooks.md` for the testwriter.
7. **ADR index row for 0352 (Twist 1).** Please add to `docs/adr/README.md` (webhooks table): `| [0352](0352-webhooks-lead-scoped-routes.md) | Webhook routes under Addendum A: owners manage every webhook, leads only their own | Addendum A (teams) | tests/db/webhooks/webhooks.test.ts |`. Twist 1 call sites in `src/modules/webhooks/routes.ts` are moved onto `orgAccess` and `requireOwnerOrLead`; this lane no longer calls `requireMember` or `requireOwner`.
