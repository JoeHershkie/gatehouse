# 0252. A refunded order is invalid_order_state, and a replayed key is answered before the state check

## Status
Accepted, 2026-12-05. Trigger: follow-up T3 (`tasks/money.md`), holdout failing C-378, audit `docs/audit/gemini-2026-12-05-1315.md` items 4 and 7.

## Context
"Only orders that are `paid` or `partially_refunded` can be refunded. Others return 409 `invalid_order_state`." and "A ticket that is already void returns 409 `already_refunded`." A `refunded` order has only void tickets, so a request naming them matches both sentences. ADR 0250 picked `already_refunded`. The holdout suite, written from SPEC.md alone, fails only C-378 at that reading, and the independent audit reads `refunded` as one of the "others".

## Decision
- `paid` and `partially_refunded` are the only refundable statuses. Every other status (`pending`, `cancelled`, `expired`, `refunded`) is 409 `invalid_order_state` once the path, role, body schema and `Idempotency-Key` header pass, whatever tickets `ticket_ids` names: a ticket of another order and a made-up id both get the 409. An empty list is a malformed body and gets 400 `validation_error` for every status (follow-up T4). `already_refunded` now means a void ticket on a `partially_refunded` order.
- After the order row is locked, a key that already answered this same request returns its stored response before the state check. The request that refunds the last ticket can therefore be replayed and still returns its 201.
- Body checks that need the order's tickets (a ticket of another order, a made-up id) come after the state check, as in ADR 0250. An empty list needs no ticket, so it is in the body schema (`minItems: 1`) and answers 400 before the state check, as SPEC's "400, then 409" orders it (T4, Gemini audit 14:15 item 2). The conformance test of C-378 sends a made-up ticket id to a cancelled order and expects `invalid_order_state`.

## Alternatives rejected
- Keep `already_refunded` for a fully refunded order: the holdout fails C-378 at that reading.
- Ticket-level 400s before the state check, as audit 13:15 item 4 proposes: the conformance test above sends exactly that request and expects 409.

## Consequences
When several requests refund the only ticket of a one-ticket order at once, the losers get `invalid_order_state` rather than `already_refunded`. With two or more tickets they get `already_refunded`, which is what the C-389 concurrency test checks.

## Held by
`tests/db/money/refunds.test.ts` ("C-378: a refunded order is invalid_order_state ...", "state: ...", "idempotency: ..."), `tests/unit/money/rules.test.ts`.
