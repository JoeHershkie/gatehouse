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
