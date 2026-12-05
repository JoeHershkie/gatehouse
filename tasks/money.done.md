# money: done

Landed on main: `b3e5ab5` (refunds, ledger, event cancellation), `76b06e2` (ADR 0250, needs), `3982b68` (balance and waitlist tests through the real order and payment routes).

## Acceptance
- Conformance: all 89 tests naming a Refunds, Ledger, refund idempotency, event-cancel or refund/ledger/cancel permission clause pass against this worktree's stack (`npm run test:conformance:fast`, started with `WEBHOOK_ALLOWED_HOSTS=host.docker.internal` so the webhook cases run instead of skipping), at main `3982b68`.
- `make verify` green on every land.
- `tests/db/money/balance.test.ts`: concurrent payments (real `POST /orders` + `/pay`) and refunds on one org end with `gross - refunded = net`, gross equal to every order ever paid, refunded equal to every ticket voided by a refund, each refund's amount equal to its tickets, and `issued` equal to the live tickets; a cancellation racing refunds and payments leaves net 0 and no live orders.

## Stubbed or local
- `tests/db/money/fixtures.ts` has `buildPaidOrder` / `buildPendingOrder` (no shared builder exists; asked in `tasks/money.needs.md`).
- `idempotencyKey()` is local to `src/modules/money/rules.ts` (a shared one is asked for).

## Seen while running the full suite, not in this lane
- C-555 (events PATCH accepts a non-object body), C-557 (check-in with a 100 kB code answers 400, test wants 404), C-536/C-546 (order creation p95 over 500 ms), C-047 (a 1.1 MB JSON body resets the connection on some route; the money routes answer 413 to the same request).

## Follow-up T1 (owner-only precedence), landed `3306e5c`
- `refunds.ts` and `cancel.ts` now check membership (404), then role (403, whether or not the order or event exists), then the order or event in this org (404), then the body (400). `tests/db/money/refunds.test.ts` and `cancel.test.ts` each have a staff + made-up id case, and a staff + another org's id case. Both failed before the change.
- Checked with curl on the stack: staff cancel or refund of a made-up id is 403; the owner gets 404; the owner's bad body on a made-up order is 404; staff on the ledger is 403; anonymous is 401. No server errors in the app log.
- Full conformance run on main `3306e5c` + this lane: 625 of 628 pass. Failing: **C-052** "404 comes before 403" (sends staff + made-up event to `/cancel`, expects 404). It fails because of T1, which this lane was asked to build. It is disputed in `docs/spec-disputes/money.md` and raised in `tasks/money.needs.md` item 5. The other two are not in this lane: C-132 (webhooks, same T1 cause) and C-530 (webhooks, already disputed).

## Follow-up T2 (undo T1: 404 before 403 again)
- T1 was reverted on main in `8d4e61e`: `refunds.ts` and `cancel.ts` look the order or event up in the org (404, staff included) before `requireOwner` (403), as SPEC "401, 404, 403, 400, then 409" and C-052 require. The tests that pin this are in `tests/db/money/refunds.test.ts` and `cancel.test.ts`: staff with a made-up id, and staff with an id from another org, get 404; staff on an id of their own org get 403.
- Dispute `docs/spec-disputes/money.md` (C-052) and needs item 5 are marked resolved.

## Twist 1 (Addendum A, teams)
- Landed `b3a0694`: `refunds.ts`, `ledger.ts` and `cancel.ts` decide through `src/shared/access.ts` (`orgAccess`, `seesEvent`, `requireRefundRight`, `requireOwnerOrLead`, `ledEventsSql`, `requireVisibleEvent`, `requireOrgOwner`); they no longer call `requireMember` or `requireOwner`. ADR `docs/adr/0251-money-lead-scope.md`.
  - Refunds: membership 404, order of the org whose event the caller sees 404, owner or lead of the event 403, then body and key 400. The event's team is checked again after the order lock.
  - Ledger: an owner keeps the v1 query (no join, p95 path unchanged); a lead's items and summary carry the same filter through the entry's order to its event's current team (B5), so a moved event's entries move with it.
  - Cancel: an uncovered event is 404 before the owner-only 403.
- Landed `0b7f7d5`: concurrent refunds by two leads and the owner racing payments; each scoped ledger's summary equals its items on every page, and Music + Sports = Toronto, Toronto + no-team = owner.
- `tests/db/money/teams.test.ts` (10 tests) failed before the change, apart from the concurrency test added after it.
- Checked with curl on the stack (teams, lead, member, three events): a lead's refund of a led event is 201; an uncovered event is 404, a covered but not led one 403, a team member 403; bad body and missing key 400 after access; the lead ledger is scoped, with the same summary on every page; a member's ledger is 403; a lead's cancel is 404 (uncovered) or 403 (led). No warnings or errors in the app log.
- Conformance at main `a5adcb7` + this lane: team-access, team-leads, team-webhooks, ledger, refunds and event-cancel have 172 tests, all passing. The full suite (`npm run test:conformance`) has 0 failures.

## Follow-up T3 (C-378 against the refund order of checks), landed `97047c7`
- A `refunded` order is now 409 `invalid_order_state`, like every status other than `paid` and `partially_refunded`, whatever `ticket_ids` names. The holdout fails only C-378, and the Gemini audit (item 7) reads it this way. ADR `docs/adr/0252-money-refunded-order-state.md`; ADR 0250 points to it.
- A key that already answered the same request is replayed after the order lock and before the state check, so the request that refunded the last ticket still replays 201. A different body under that key on a refunded order is 409 `invalid_order_state`.
- Body checks that need the order's tickets (an empty list, a ticket of another order, a made-up id) stay after the state check. Conformance C-378 sends a made-up ticket id to a cancelled order and expects 409, so audit item 4 (400 first) is not followed. Schema 400s (body shape, missing or malformed key) still come first.
- `tests/db/money/refunds.test.ts`: the new C-378 test and the changed `state:` assertion failed before the change; the replay assertions guard the reorder. Checked with curl on the stack (full refund 201, replay 201, new key / empty list / foreign ticket / same key with a different body 409 `invalid_order_state`, missing key and bad body 400). No server errors in the app log. The refunds, event-cancel, ledger and load refunds-ledger conformance files pass (76 of 76).
- Trade-off: when several requests race to refund the only ticket of a one-ticket order, the losers now get `invalid_order_state`, not `already_refunded`. The conformance concurrency test (C-389) uses a two-ticket order.

## Twist 2 (Addendum B: fees and tax in refunds, event cancel and the ledger), landed `95ac94e`
- Refund: each ticket's `refunded_cents = refundCents(ticket, "refund")` (price paid + tax), set in the UPDATE that voids it; the refund amount and its ledger entry are the sum; fees are never refunded. Seats of voided tickets are freed (`releaseTicketSeats`) before `releaseUnits`.
- Event cancel: the waitlist is cleared and the event set `cancelled` **before** anything is released, because `releaseHolds` offers freed units to the waitlist of any still-published event. Pending orders go through `releaseHolds` (reserved units, held seats, promo redemptions). Each still-live ticket is voided with `refundCents(ticket, "event_cancelled")`, or 0 for a comp; its seat is freed; one refund and one ledger entry per paid order (D1: tickets refunded earlier are not paid again).
- Ledger summary: `fees_cents` and `tax_cents` are what ever-paid orders charged minus what refunds paid back (a fee only by an event cancel, tax by any refund). It is one statement over the same scope as gross (owner: whole org; lead: led events). ADR `docs/adr/0253-money-fees-tax-refunds.md`.
- Performance: my first version (a lateral read per payment entry) took about 300 ms on the C-539 dataset and failed C-545. It was replaced before landing by the set-based query (6 to 15 ms under load average 40). With it, `load/latency.test.ts` passes every route.
- Tests: `tests/db/money/identity.test.ts` (5 tests, all failing before the change). It checks the ADR 0006 identity in SQL after payments, refunds and a cancel; exact owner and lead summaries; transferred-ticket refunds (C-864, C-865); seat release on refund and cancel; promo redemption release; and no waitlist promotion on cancel. `balance.test.ts` now runs its concurrent payments, refunds and cancel with fees and tax and checks the v3 identity. Unit tests in `tests/unit/money/rules.test.ts`.
- Checked with curl on the stack, through the real routes, with a 300 fee and a 13% tax: order 6,328; one-ticket refund 2,864 (fee kept); a ticket's `refunded_cents` 2,864; after a partial refund then a cancel, the order's tickets are 2,864 and 3,164; a second cancel is 409; the pending order is cancelled; the summary gross 12,656, refunded 8,892, net 3,764, fees 900, tax 364 all match by hand. No server errors in the app log.

## Follow-up T4 (empty `ticket_ids`), landed `95ac94e`
- `ticket_ids` has `minItems: 1` in the body schema, so an empty list is 400 `validation_error` for every order status, before the state check. A made-up or other-order id on a non-refundable order stays 409 (ADR 0252, updated). The database tests in `refunds.test.ts` failed before the change. Curl: empty list on a pending order 400, made-up id 409.

## Follow-up T5 (event cancel releases promo redemptions; no waitlist promotion)
- Already in `95ac94e`. `cancelEventInTx` deletes the event's waitlist and sets the event `cancelled` before calling `releaseHolds`, which releases redemptions, held seats and reserved units. `tests/db/money/identity.test.ts`, "an event cancel releases a pending order's promo redemption and never promotes the waitlist", has a pending order with a code (redeemed 1, then 0) and one person on the waitlist who gets no order. It failed before the Twist 2 change.

## Conformance
- At `40f9a7e`, the money files (money-refunds, load/money, transfers, load/transfers, event-cancel, ledger, refunds, load/refunds-ledger) ran 125 tests: 121 pass, 0 fail, 4 skipped. The testwriter's Twist 2 commit retagged C-396 to C-778, which resolved the ledger part of my dispute.
- Full suite (`npm run test:conformance`), 1,161 tests: 45 failed, all outside this lane's code. The run used a stale image (built before the seats lane landed). After rebuilding on `f085f2f`, the files with failures leave 15:
  - CSV export with the seat column: C-827, C-434.
  - The attendee list has no `seat`: C-825, C-826. C-819 "a seat bought, refunded and bought again" fails only on this: the refund and the rebuy both succeed.
  - Seat races and CSV import of seated rows: C-819 to C-821, C-823.
  - 401 on the new routes: C-039, C-040.
  - Promo injection strings: C-556, C-693.
  - `tenancy/isolation.test.ts` "C-368 C-679 the ledger and its summary count only the org's own money": the last test that still compares the v1 three-field summary. It stays in `docs/spec-disputes/money.md`.
- The latency suite passed on every route when run alone (ledger included). In the full run it failed under machine load, as every timed route did.

## Recheck at main `a9818da`
- Every conformance file that mentions refunds, the ledger or cancel (44 files, 232 tests) ran against this lane's stack. The only failures were the disputed `tenancy/isolation.test.ts` C-368 C-679 (v1 three-field summary; the values are right, the two Addendum B fields are extra) and `load/latency.test.ts`, whose seed hit its 115 s timeout with four files running at load average 32. Run alone, the latency file passes on every route, C-545 (ledger) included; seeding took 213 s.
- Open audit items about money (Gemini 13:15 item 7; 14:15 items 2 and 6) are covered by T3 and T4. `docs/audit/holdout.md` still lists C-378, but that run used `1363dba`, before T3 (`97047c7`).

## Full suite at main `807cee2`
- `tenancy/` (250 tests, including the new team-position matrix over the refund, ledger and cancel routes) all pass. The isolation test now expects the five Addendum B summary keys (`48e6a1b`), so the C-368/C-679 dispute is settled.
- `npm run test:conformance` (1,258 tests, expiry included, run at load average 90 to 136): 3 fail, all in `security/addendum-b.test.ts` (C-039, C-040: the test sends a GET with a body; C-556/C-693: the test reads the promo list as data). Promos disputed them and the lead sent them to the test writer (`239c0dd`, `c829b2d`). No test naming a Refunds, Ledger or event-cancel clause fails.

## Follow-up T4 (C-402 red in the holdout at `fe10598`), landed `1dc49b1`, `f886a69`, `227adbc`
- Found by a black-box race on the stack: 30 payments and 30 refunds while a reader pulled the whole ledger (one page). 4 of 133 reads returned entries that did not sum to the summary in the same response. The page and the summary were two queries run with `Promise.all`, each on its own pool connection, so each read its own snapshot. Once the writes stopped, every total was exact, which is why the earlier after-the-race tests stayed green.
- Fix (`f886a69`, ADR `docs/adr/0254-money-ledger-one-snapshot.md`): the page and the three summary parts are one statement (CTEs, totals `LEFT JOIN` page), so one snapshot and still one round trip. On the 5,000-entry latency org it takes 24 ms at load average 65.
- Tests: `tests/db/money/ledger.test.ts` "a ledger read while payments and refunds commit answers items and summary from one moment" (four readers during the race; 12 mismatched reads before the fix, 0 after). `balance.test.ts` now also checks every entry: one payment entry per paid order at its `total_cents`, and refund entries one to one with refund rows by amount. Its "fees kept on a cancel" check is now an exact value. The old `> 0` assumed a refund beat the cancel, and that failed when the cancel won.
- Rechecked on the stack after the fix: the reproducer read 0 bad in 79 and in 73 reads. A wider race (two events, a sold-out type with 14 on the waitlist, promoted orders paid, double pays, duplicate refunds with the same and different keys, full refunds, an event cancel mid-race) balanced exactly against the orders and tickets read through the API, with 0 5xx and no errors in the app log. The 35 conformance files naming refund, ledger or cancel clauses had 0 failures.
- Not fixed, by design (ADR 0254): a client that walks the pages *while* entries are still being written can miss an entry. Its `seq` is taken before an entry already read, but it commits after it. After the writes stop, a walk sees every entry.
- Full suite (`npm run test:conformance`, 1,579 tests) on main `a488f5c` + this lane: 1 failure, C-092 in `edge/pagination.test.ts`. It checks that five lists, the ledger among them, are oldest first by `created_at`. The cause was `created_at` set at transaction start. The lead fixed it in the schema (`8561ecd`, `clock_timestamp()`), and on `d422fe3` the edge pagination, ledger and load refunds-ledger files all pass. No refund, ledger or event-cancel clause fails.
