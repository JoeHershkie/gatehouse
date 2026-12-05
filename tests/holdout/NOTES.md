# Holdout Suite Notes

## 1. Clause Coverage Summary

All **874** clauses in `spec/clauses.json` (`C-001` through `C-874` — **852 active** plus **22 superseded**: 16 v1 permission clauses replaced by Addendum A `C-668`–`C-683` and 6 v1 clauses replaced by Addendum B `C-764`, `C-765`, `C-776`, `C-778`, `C-781`, `C-827`) have at least one dedicated test in `holdout/*.test.mjs` whose title starts with `<clause-id>:`.

- **Always-run black-box HTTP tests:** 780 clauses (485 v1 + 109 Addendum A + 186 Addendum B)
- **Environment-gated black-box HTTP tests (run when env permits, otherwise skipped — never passed):**
  - Expiry (`ORDER_HOLD_SECONDS <= 30`): 9 clauses (`C-028`, `C-352`, `C-353`, `C-354`, `C-355`, `C-413`, `C-421`, `C-733`, `C-804`)
  - Webhook allowed-host exemption (`WEBHOOK_ALLOWED_HOSTS` non-empty): 4 clauses (`C-032`, `C-532`, `C-533`, `C-534`)
  - Webhook live delivery (`WEBHOOK_RECEIVER_HOST` set; `C-519` also requires `WEBHOOK_RETRY_BASE_SECONDS <= 2`): 37 clauses (`C-030`, `C-279`, `C-282`, `C-391`, `C-418`, `C-493`–`C-496`, `C-498`–`C-523`, `C-652`, `C-655`, `C-657`, `C-851`–`C-853`)
  - Scale / p95 latency benchmark (`RUN_PERF_TESTS=1`): 13 clauses (`C-535`–`C-547`)
- **Inherently untestable black-box over HTTP (always skipped):** 31 clauses

---

## 2. Clauses Not Tested Black-Box Over HTTP (Always Skipped)

| Clause IDs | Category | Why untestable black-box over HTTP |
| --- | --- | --- |
| `C-001`, `C-004`–`C-010` | Submission documentation | Verifying `README.md`, `HARNESS.md`, `DECISIONS.md`, and harness files requires inspecting the submission repo, not HTTP endpoints. |
| `C-002`, `C-003`, `C-011`, `C-015`–`C-018` | Docker Compose lifecycle & persistence | Testing `docker compose up` readiness within 60s, default bind on `localhost:8080`, data persistence across `docker compose restart`, and clean reset via `docker compose down -v` requires controlling the app's containers/volumes. |
| `C-027`, `C-029`, `C-031`, `C-033`, `C-034`, `C-554` | Compose defaults & env config | Verifying `docker-compose.yml` defaults (`ORDER_HOLD_SECONDS=600`, `WEBHOOK_RETRY_BASE_SECONDS=2`, `WEBHOOK_ALLOWED_HOSTS=""`, comma-separated multi-host parsing via restart, env-driven config) requires inspecting `docker-compose.yml` or restarting the container with alternate env values. |
| `C-041`, `C-187`, `C-188` | 24-hour token expiry | Tokens expire after 24 hours; there is no black-box clock control to mint or fast-forward a valid token past 24 hours within a test run. |
| `C-180` | Password hashing algorithm | Confirming passwords are stored as bcrypt, scrypt, or argon2 salted hashes requires inspecting database storage or source code. |
| `C-331` | 24-hour idempotency retention | Confirming `Idempotency-Key` records remain stored for at least 24 hours cannot be waited out in a test suite. |
| `C-348`, `C-552` | Server log redaction | Verifying that full card numbers, passwords, tokens, and webhook secrets never appear in server logs requires reading container stdout/stderr or log files. |
| `C-524` | Webhook delivery across restart | Confirming pending webhook retries survive an app restart requires restarting the app container mid-retry. |
| `C-531` | Delivery-time SSRF (DNS rebinding) | Verifying private-IP blocking specifically at delivery time (after passing registration) requires an authoritative DNS server performing DNS rebinding between registration and delivery. |
| `C-553` | No hardcoded credentials in repo | Requires inspecting the app source repository. |

### Environment-Gated Clauses

- **Expiry (`C-028`, `C-352`, `C-353`, `C-354`, `C-355`, `C-413`, `C-421`, `C-733`, `C-804`):** Run only when `ORDER_HOLD_SECONDS` is set and `<= 30` (sleeping `ORDER_HOLD_SECONDS + 3` seconds). Otherwise skipped so a default 600s hold does not stall the suite.
- **Webhook delivery (`C-030`, `C-279`, `C-282`, `C-391`, `C-418`, `C-493`–`C-496`, `C-498`–`C-523`, `C-652`, `C-655`, `C-657`, `C-851`–`C-853`):** Run only when `WEBHOOK_RECEIVER_HOST` is set; the suite starts an ephemeral HTTP server on `0.0.0.0:0` and registers `http://$WEBHOOK_RECEIVER_HOST:<port>/...`. `C-519` (exhausting all 5 attempts = `15 * WEBHOOK_RETRY_BASE_SECONDS`) is also skipped if `WEBHOOK_RETRY_BASE_SECONDS > 2`.
- **Allowed hosts (`C-032`, `C-532`, `C-533`, `C-534`):** Run only when `WEBHOOK_ALLOWED_HOSTS` is non-empty.
- **Load & p95 latency (`C-535`–`C-547`):** Implemented in `18-perf-and-untestable.test.mjs` (seeds 100 events, 10,000 tickets, 5,000 ledger entries and runs 50 concurrent clients across all 7 benchmarked routes), gated behind `RUN_PERF_TESTS=1` so routine holdout runs finish in ~65 seconds without saturating the server during functional/concurrency runs.

---

## 3. Spec Ambiguities and Chosen Readings

Each ambiguity lists the clause(s), the two readings, and the reading chosen for the holdout suite.

### 1. Login rate limit boundary (`C-190`, `C-191`, `C-194`)
- **Spec:** "More than 10 failed logins for one email within 60 seconds returns 429 `rate_limited` for that email until the window passes, even with the right password."
- **Two readings:** (a) Attempts 1–10 return `401 unauthenticated` and the 11th attempt immediately returns `429 rate_limited` (even with the correct password); (b) the 11th failure still returns `401` and only the 12th returns `429`.
- **Chosen:** (a), matching `spec/ambiguities.md` A1 (confirmed by organisers) and `holdout/SKILL.md`. Counted case-insensitively per email.

### 2. Public routes with an invalid/missing `Authorization` header (`C-235`, `C-239`, `C-440`)
- **Spec:** `GET /api/events`, `GET /api/events/{eventId}`, and `GET /api/events/{eventId}/cover` are "Anyone, no auth".
- **Two readings:** (a) Ignore any `Authorization` header and serve anonymously; (b) validate a supplied header and return `401` if invalid.
- **Chosen:** Tests call public routes without `Authorization` (and do not assert 401 when an invalid header is passed), consistent with `spec/ambiguities.md` A2 and `spec/contract.md`.

### 3. `cover_url` format (`C-436`, `C-482`)
- **Spec:** `PUT /api/orgs/{orgId}/events/{eventId}/cover` returns `200 {cover_url}`.
- **Two readings:** (a) Relative path `/api/events/{eventId}/cover`; (b) absolute URL `http://.../api/events/{eventId}/cover`.
- **Chosen:** Tests accept either relative path (prefixed with `BASE_URL`) or absolute URL when fetching `cover_url`, matching `spec/ambiguities.md` A3 ("tests fetch whatever `cover_url` returns").

### 4. Event cancellation refund ledger entries & webhooks (`C-277`, `C-278`, `C-279`)
- **Spec:** "refunds every one of them that was paid for (with ledger entries and `order.refunded` webhooks)".
- **Two readings:** (a) One `refund` ledger entry and one `order.refunded` webhook per affected paid order; (b) one per refunded ticket.
- **Chosen:** (a), confirmed by organisers in `spec/ambiguities.md` A4 and specified in `spec/contract.md`.

### 5. Zero-amount refunds on free orders (`C-390`)
- **Spec:** Free order writes no `payment` ledger entry; "Each refund writes one `refund` ledger entry and fires `order.refunded`."
- **Two readings:** (a) Refunding a free order writes a `refund` ledger entry with `amount_cents: 0` and fires `order.refunded`; (b) no ledger entry is written.
- **Chosen:** (a), confirmed by organisers in `spec/ambiguities.md` A5.

### 6. `GET /api/orgs` item shape (`C-163`, `C-165`)
- **Spec:** "`200` paginated list of orgs the caller belongs to, each with the caller's `role`".
- **Two readings:** (a) Flat org object with a `role` field (`{id, name, slug, role, ...}`, as in `spec/contract.md`); (b) wrapped `{org: {...}, role}` mirroring `GET /members`.
- **Chosen:** Helper accepts either flat `{id, name, slug, role}` or `{org, role}` while strictly checking org ID, membership isolation, and `role` value.

### 7. Ticket `code` visibility & entropy (`C-360`, `C-428`, `C-508`)
- **Spec:** "Each ticket has a `code` with at least 128 bits of randomness." "Ticket codes are never sent in webhooks."
- **Two readings:** (a) Standard UUIDv4 (122 random bits) is acceptable; (b) literally at least 128 bits of randomness (e.g., 32+ hex chars / 22+ base64url chars from 16+ random bytes).
- **Chosen:** (b) Literal reading: `C-360` checks that estimated entropy is at least 128 bits (rejecting 122-bit UUIDv4). `C-508` verifies no issued ticket code appears anywhere in raw webhook bodies and no `code` key appears on webhook ticket objects.

### 8. Testing "after the event has started" (`C-270`, `C-284`, `C-321`, `C-404`)
- **Spec:** Only requires `ends_at` after `starts_at`; does not forbid creating or patching an event with a past `starts_at_local`.
- **Two readings:** (a) Creating/patching past events is allowed so started-event rules can be exercised immediately; (b) creating an event in the past is rejected with 400.
- **Chosen:** (a) Literal reading (the spec has no future-only constraint on `starts_at_local`). For `C-404` (waitlist join on a sold-out started event), the test creates a future event, sells it out, then `PATCH`es `starts_at_local`/`ends_at_local` into the past.

### 9. CSV export formula neutralization (`C-473`)
- **Spec:** "The file must be safe to open in Excel or Google Sheets, whatever attendees typed as their name."
- **Two readings:** (a) Prefix any cell starting with `=`, `+`, `-`, `@`, `\t`, or `\r` (e.g., with `'`) so spreadsheet apps treat it as text; (b) strip dangerous characters.
- **Chosen:** Test parses exported CSV with an RFC 4180 parser and asserts that no exported `name` cell begins with `=`, `+`, `-`, `@`, `\t`, or `\r` after CSV unquoting.

### 10. Refund amount after ticket type price change (`C-380`)
- **Spec:** "The amount is the sum of those tickets' prices."
- **Two readings:** (a) The price each ticket was bought at; (b) the ticket type's current `price_cents` after a `PATCH`.
- **Chosen:** (a), matching `spec/ambiguities.md` and `spec/contract.md`.

### 11. Error precedence on malformed/huge JSON bodies (`C-557`, `C-558`)
- **Spec:** "The app must survive malformed input (bad JSON, wrong types, huge strings, unexpected fields) with a 4xx, never a 500 or a crash."
- **Two readings:** (a) Unknown fields are ignored (2xx) or rejected (4xx), never 5xx; huge JSON bodies > 1 MB return `413 payload_too_large` or `400 validation_error`.
- **Chosen:** `C-557` accepts `400 validation_error` or `413 payload_too_large` (never 5xx); `C-558` accepts `201` (verifying unknown `status: "published"` did NOT override `draft`) or `4xx` (never 5xx).

### 12. Pagination `next_cursor` on exact page-size boundary (`C-091`)
- **Spec:** "`next_cursor` null on the last page".
- **Two readings:** (a) When total items equals `limit` (e.g., 5 items with `limit=5`), `next_cursor` is immediately `null` (using `limit + 1` lookahead); (b) `next_cursor` is non-null and a subsequent request returns `items: []` and `next_cursor: null`.
- **Chosen:** (a) Literal reading — 5 items with `limit=5` IS the last page, so `next_cursor` must be `null`.

---

## 4. Addendum A (Teams, Spec v2) Ambiguities and Chosen Readings

All 112 Addendum A clauses (`C-572`–`C-683`) are covered in `19-teams-crud-constraints.test.mjs`, `20-teams-events-access.test.mjs`, and `21-teams-leads-webhooks.test.mjs`. The 16 superseded v1 clauses (`C-117`, `C-120`, `C-126`, `C-129`, `C-132`, `C-138`, `C-143`, `C-145`, `C-146`, `C-367`, `C-369`, `C-393`, `C-487`, `C-490`, `C-492`, `C-497`) remain valid for ungrouped (no-team) staff and are retained in the existing files alongside dedicated replacement tests for `C-668`–`C-683`.

### 13. Lead access to webhook deliveries (`C-683`, `ambiguities.md` B1)
- **Spec:** Rule 5 grants leads "manage webhooks"; the Leads section names "create, list and delete" and says "the lead only sees and deletes their own webhooks", without explicitly naming `GET /webhooks/{id}/deliveries`.
- **Two readings:** (a) Leads can read deliveries of their own webhooks (and get 404 for another user's webhook); (b) deliveries stay owner-only (403 for leads).
- **Chosen:** (a), matching `spec/ambiguities.md` B1 and `clauses.json` `C-683`.

### 14. Creating an event in an uncovered team of the same org (`C-641`, `ambiguities.md` B2)
- **Spec:** "On create, staff in teams can set `team_id` to no team or to any team whose events they would cover." Status code for another team of the same org is not stated.
- **Two readings:** (a) `403 forbidden`, because every org member can see all teams in the org (`GET /teams`); (b) `404 not_found`.
- **Chosen:** (a), matching `spec/ambiguities.md` B2 and `clauses.json` `C-641`. Another org's team or an unknown id is `404 not_found` (`C-638`).

### 15. Former lead calling webhook routes (`C-656`, `C-657`, `ambiguities.md` B3)
- **Spec:** "A lead whose team membership is removed keeps their webhooks, which receive nothing until they lead events again."
- **Two readings:** (a) Webhook route access requires currently leading at least one team, so a former lead gets `403 forbidden` on webhook routes while their webhooks stay intact (visible to org owners and to the user again once they lead a team); (b) a former lead can still list/delete their own retained webhooks.
- **Chosen:** (a), matching `spec/ambiguities.md` B3.

### 16. `PATCH` event with unchanged `team_id` (`C-643`, `ambiguities.md` B4)
- **Spec:** "Changing an existing event's `team_id` needs one of these: the org owner role, or leading the event's current team **and** the new team."
- **Two readings:** (a) Sending the event's current `team_id` unchanged is not a team change and needs only normal edit rights; (b) sending `team_id` at all requires owner or double-lead rights.
- **Chosen:** (a), matching `spec/ambiguities.md` B4.

### 17. Ledger scope after moving an event between teams (`C-649`, `ambiguities.md` B5)
- **Spec:** "A lead can view the ledger. It only contains entries for events they lead, and `summary` covers the same entries."
- **Two readings:** (a) Filtered by the event's *current* team at query time (moving an event moves its ledger entries into the new lead's view); (b) frozen to the team the event belonged to when the entry was created.
- **Chosen:** (a), matching `spec/ambiguities.md` B5.

### 18. Lead webhook fan-out timing (`C-652`, `C-657`, `ambiguities.md` B6)
- **Spec:** "it only receives events for events the lead leads when the event fires."
- **Two readings:** (a) Evaluated at action commit time when the event fires; (b) evaluated asynchronously at delivery attempt time.
- **Chosen:** (a), matching `spec/ambiguities.md` B6.

### 19. Deleting a team whose events are cancelled & tension with `event_cancelled` (`C-663`, `ambiguities.md` B7)
- **Spec:** "Deleting a team with child teams or events returns 409 `team_not_empty`." Meanwhile v1 (`C-266`) says "Editing, publishing or cancelling a cancelled event ... returns 409 `event_cancelled`."
- **Two readings:** (a) Cancelled events still belong to the team and block team deletion (`409 team_not_empty`); (b) only non-cancelled events block deletion. Also note a tension in `spec/ambiguities.md` B7, which says "Only moving the events off (owner PATCH) empties the team" — yet v1 `SPEC.md` forbids `PATCH` on a cancelled event (`409 event_cancelled`).
- **Chosen:** (a) `C-663` asserts `409 team_not_empty` for draft, published, and cancelled events, and verifies moving a *draft* event off (`PATCH team_id: null`) unblocks deletion without assuming `PATCH` on a cancelled event is allowed.

### 20. Precedence between `team_cycle` and `team_too_deep` (`C-661`, `ambiguities.md` B8)
- **Spec:** Moving a root team under its own level-5 descendant triggers both a cycle and depth > 5.
- **Two readings:** (a) `400 team_cycle` takes precedence (a cycle has no finite depth); (b) `400 team_too_deep` takes precedence.
- **Chosen:** (a), matching `spec/ambiguities.md` B8.

### 21. Historical v2 target-app failure (`C-378`) — now resolved
- **Spec:** "Only orders that are `paid` or `partially_refunded` can be refunded. Others return 409 `invalid_order_state`."
- **Observed:** Previously failed on v2 (`already_refunded` instead of `invalid_order_state`); now passes against `http://localhost:8790`.

---

## 5. Addendum B (Promo Codes, Fees & Tax, Reserved Seats, Transfers — Spec v3) Ambiguities and Chosen Readings

All **191** Addendum B clauses (`C-684`–`C-874`) are covered in `22-promo-codes.test.mjs`, `23-fees-tax-ledger.test.mjs`, `24-reserved-seats.test.mjs`, and `25-ticket-transfers.test.mjs`. Existing tests invalidated by Addendum B were updated in:
- `11-refunds-ledger.test.mjs`, `20-teams-events-access.test.mjs`, `21-teams-leads-webhooks.test.mjs`: ledger `summary` now includes `fees_cents` and `tax_cents` (per `C-778`).
- `13-checkin-attendees-csv.test.mjs`: CSV export columns now include `seat` after `ticket_type` (`ticket_id, email, name, ticket_type, seat, status, checked_in_at`, shifting `status` to column index 5 and `checked_in_at` to index 6, per `C-827`).

### 22. Event cancel after a partial normal refund (`C-774`, `C-779`, `C-781`, `ambiguities.md` D1)
- **Spec:** "Cancelling an event refunds everything paid, fees included: `price_paid_cents + fee_cents + tax_cents` for each ticket."
- **Two readings:** (a) Applies to each ticket still valid when the event is cancelled; tickets refunded earlier via normal refund keep `refunded_cents = price_paid + tax` and their fee remains charged in `summary.fees_cents`; (b) event cancel retroactively refunds fees kept from earlier normal refunds.
- **Chosen:** (a), matching `spec/ambiguities.md` D1 and `spec/contract.md`.

### 23. Shape of `ticket.transferred` webhook `data` (`C-851`–`C-853`, `ambiguities.md` D2)
- **Spec:** "Its `data` holds the ticket without its code, plus `from_email` and `to_email`."
- **Two readings:** (a) Nested `{"ticket": {...no code}, "from_email": "...", "to_email": "..."}` matching all other webhook events; (b) flat ticket fields beside `from_email` and `to_email`.
- **Chosen:** (a), matching `spec/ambiguities.md` D2 and `spec/contract.md`.

### 24. Seat map of an unseated ticket type (`C-799`, `ambiguities.md` D3)
- **Spec:** `GET /api/events/{eventId}/ticket-types/{ttId}/seats` for published events.
- **Two readings:** (a) `404 not_found` for an unseated ticket type (no seat map exists); (b) `200` with an empty list; (c) `400`.
- **Chosen:** (a), matching `spec/ambiguities.md` D3 and `spec/contract.md`.

### 25. `refunded_cents` on non-void tickets (`C-775`, `ambiguities.md` D4)
- **Spec:** "Each void ticket records `refunded_cents`, the amount paid back for it."
- **Two readings:** (a) Every ticket carries integer `refunded_cents: 0` until voided; (b) `null` or omitted until voided.
- **Chosen:** (a), matching `spec/ambiguities.md` D4 and `spec/contract.md`.

### 26. Transferring a ticket on a cancelled event vs `ticket_void` precedence (`C-839`, `ambiguities.md` D5)
- **Spec:** `C-836` says transferring a void ticket returns `409 ticket_void`; `C-839` says transferring when the event is not published returns `409 transfer_closed` (and `clauses.json` `C-839` notes `event not published (cancelled)`). Meanwhile cancelling an event voids every ticket of that event, and `ambiguities.md` D5 orders `ticket_void` before `transfer_closed`.
- **Two readings:** (a) Checking `ticket_void` before `transfer_closed` (per D5) means a cancelled event's ticket returns `409 ticket_void`, while a CSV-imported valid ticket on a `draft` event is `valid` on a non-published event and returns `409 transfer_closed`; (b) checking event status before ticket status makes a cancelled event return `409 transfer_closed`.
- **Chosen:** `C-839` strictly asserts `409 transfer_closed` for a valid CSV-imported ticket on a `draft` event (unambiguously non-published and valid), and for a cancelled event accepts either `409 ticket_void` (D5) or `409 transfer_closed` (`clauses.json` `C-839` literal note).

### 27. `GET /api/tickets/{ticketId}` access by org owners/staff (`C-833`, `C-834`, `ambiguities.md` D6)
- **Spec:** "The ticket's current holder ... Anyone else gets 404 on both routes."
- **Two readings:** (a) Literally the current holder only — org owners and staff who are not the holder get `404 not_found`; (b) org owners/staff may also read `GET /api/tickets/{ticketId}`.
- **Chosen:** (a), matching `spec/ambiguities.md` D6 and `spec/contract.md`.

### 28. Promo code window and `active` check timing (`C-722`, `ambiguities.md` D7)
- **Spec:** "Each ticket is priced when its order is created, and stores these values, which never change afterwards."
- **Two readings:** (a) Promo `active` and `starts_at`/`ends_at` are checked only at order creation, so a pending order can still be paid after the code is deactivated or expires; (b) re-checked on payment.
- **Chosen:** (a), matching `spec/ambiguities.md` D7.

### 29. Waitlist promotion with price 0 and non-zero fee (`C-764`, `C-765`, `ambiguities.md` D8)
- **Spec:** "An order is free only when its `total_cents` is 0. A ticket with price 0 but a fee is not free."
- **Two readings:** (a) A waitlist promotion for a `price_cents: 0, fee_cents: 200` ticket type creates a `pending` order (including tax on the fee); only `total_cents === 0` is created `paid` immediately; (b) waitlist promotions ignore fees.
- **Chosen:** (a), matching `spec/ambiguities.md` D8 and `spec/clauses.json` `C-764`.

### 30. Target-app state observed during Addendum B holdout update
- Against `http://localhost:8790` at the time of writing, the running server is at a pre-completion Addendum B build: baseline schema/serializer fields (`fee_cents: 0`, `tax_rate_bps: 0`, `discount_cents: 0`, `seat: null`, `ticket.transferred` subscription) are present, while the new Addendum B routes (`/promo-codes`, `/seats`, `/tickets/{id}`, `/tickets/{id}/transfer`), fee/tax/promo pricing, updated ledger summary fields (`fees_cents`, `tax_cents`), and CSV `seat` column are not yet implemented on the running instance. All failing clauses on this run are genuine unimplemented Addendum B requirements, not test bugs.
