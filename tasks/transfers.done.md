# Lane transfers: done

- Landed: `09f494e` (routes, conditional transfer, webhook, unit and database tests, ADR 0700). The dispute and this file land after it.
- Conformance, on this worktree's stack at main `c4bfa51`: every test naming C-828 to C-855 and C-859 to C-865 passes, except two tests in `tests/conformance/security/addendum-b.test.ts` ("every new non-public route returns 401 ..."). Those throw `Request with GET/HEAD method cannot have body` inside the test client, because `bodyFor` gives a body to `GET .../promo-codes`. That is disputed in `docs/spec-disputes/transfers.md`. By hand, both transfer routes answer 401 without a token and with a forged, malformed or non-Bearer one.
- Database tests (`tests/db/transfers/transfers.test.ts`): each of transfer vs check-in, transfer vs refund and transfer vs transfer runs 8 times and has exactly one winner; the loser gets 404, `ticket_checked_in` or `ticket_void` as the spec says, and the row ends in the matching state.
- Stubs: none.
- Readings taken (ADR 0700): `holder_name` is kept on transfer; `to_email` is stored as sent; `from_email` in the webhook is the stored holder email before the change; `GET /api/tickets/{id}` shows a void ticket to its holder; when the refusal re-read finds no reason, the update is retried, at most 3 attempts in all.
- Open requests: `tasks/transfers.needs.md` (ADR index row for 0700; email rule location).
