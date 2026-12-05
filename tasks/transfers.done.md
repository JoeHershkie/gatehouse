# Lane transfers: done

- Landed: `09f494e` (routes, conditional transfer, webhook, unit and database tests, ADR 0700). The dispute and this file land after it.
- Conformance, on this worktree's stack at main `c4bfa51`: every test naming C-828 to C-855 and C-859 to C-865 passes, except two tests in `tests/conformance/security/addendum-b.test.ts` ("every new non-public route returns 401 ..."). Those throw `Request with GET/HEAD method cannot have body` inside the test client, because `bodyFor` gives a body to `GET .../promo-codes`. That is disputed in `docs/spec-disputes/transfers.md`. By hand, both transfer routes answer 401 without a token and with a forged, malformed or non-Bearer one.
- Database tests (`tests/db/transfers/transfers.test.ts`): each of transfer vs check-in, transfer vs refund and transfer vs transfer runs 8 times and has exactly one winner; the loser gets 404, `ticket_checked_in` or `ticket_void` as the spec says, and the row ends in the matching state.
- Stubs: none.
- Readings taken (ADR 0700): `holder_name` moves with the ticket (follow-up T1, below); `to_email` is stored as sent; `from_email` in the webhook is the stored holder email before the change; `GET /api/tickets/{id}` shows a void ticket to its holder; when the refusal re-read finds no reason, the update is retried, at most 3 attempts in all.
- Open requests: `tasks/transfers.needs.md` (ADR index row for 0700; email rule location).

## Follow-up T1: the new holder's name moves with the ticket

- Landed: `f189755`. The one conditional UPDATE also sets `holder_name` to the name of the user whose `email_lower` is `lower(to_email)`, or `''` when no account has that email. Still one statement, so the race guarantees in ADR 0700 hold (ADR amended).
- Database test: "the holder's name moves with the ticket ..." in `tests/db/transfers/transfers.test.ts` failed before the change (got the buyer's name) and passes after: a registered recipient's name, then `''` after a transfer to an unregistered email, read through the attendee list and its `?q=` search.
- By hand on the stack: the transfer response, attendee list and CSV show the recipient's name (or empty) after each transfer; 400, 401 and 404 cases unchanged; no 5xx in the app log.
- Full conformance suite on this worktree's stack at `f189755`'s parent: 1216 pass, 71 skipped, 3 fail. Two are the disputed 401 tests above (dispute 1, still unanswered). The third, "C-556 C-693 C-694 C-720 injection strings as a promo code ...", belongs to lane promos.
- Reading for the lead's `ambiguities.md`: `tasks/transfers.needs.md` item 3.
