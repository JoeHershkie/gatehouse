# Lane promos: done

Landed: 7158cc8..243eeb5 (routes, seam hardening, needs, ADR 0600, unit and database tests), 239c0dd (disputes).

## Acceptance
- Conformance, own stack, `ORDER_HOLD_SECONDS=5`, on f085f2f plus this lane: every test naming C-684 to C-716, C-726, C-727, C-737, C-738, C-868 to C-871 passes except three that fail inside the test (disputed in `docs/spec-disputes/promos.md`): the two Addendum B 401 tests send a body on `GET .../promo-codes` (fetch throws before any request), and the promo injection test reads `list.body.data` where every list returns `items`. Checked by hand: those routes answer 401 without or with a bad token, and the injection strings are 400 at creation and 400 `invalid_promo_code` on an order.
- `tests/conformance/load/promos.test.ts` 4/4 and `tests/conformance/expiry/promos.test.ts` 4/4.
- Whole suite once: 1161 tests, 1092 pass, 17 fail, 52 skipped. The other 14 failures are other lanes' clauses (seats: C-819 to C-827 export, attendees and import; C-368/C-679 ledger; C-536 load p95; C-294 cancel, which expired under the 5 s hold on a loaded machine).
- Database tests: 30 concurrent claims at `max_redemptions` 5 end with exactly 5 rows and `redeemed` 5; 10 concurrent claims by one user end with exactly 1; releases racing claims keep `redeemed` equal to the rows and within max; release through buyer cancel and through the expiry sweep; routes (access, team coverage, validation, pagination, PATCH rules, cancelled event, concurrent creates of one code).
- `make verify` green on each land.

## Stubs and open requests
- None stubbed. `tasks/promos.needs.md` asks lane orders to reclaim due orders holding a claim on the code (`dueRedemptionOrders`, new export) before `findUsablePromo`, and lane money to call `releaseRedemptions` for pending orders in event cancel.
