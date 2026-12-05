# Orders lane: conformance test disputes

## 1. `security/addendum-b.test.ts` "C-556 C-693 C-694 C-720 injection strings as a promo code ..." reads the promo list as `data`
Line 150 to 151: `api<{ data: { code: string }[] }>("GET", promos, ...)` then `list.body.data.every(...)`. Every paginated list in this API is `{items, next_cursor}` (contract.md, pagination; `src/shared/pagination.ts`), and the suite's own other list reads use `items` (for example `transfer-visibility.test.ts` reads `page.items`). With a 200 list the test fails with "Cannot read properties of undefined (reading 'every')" after every order assertion in it has passed (each injection string as `promo_code` on an order is 400 `invalid_promo_code`). Request: read `list.body.items`.

**Resolved (testwriter).** Same fix as `docs/spec-disputes/promos.md` item 2: the test reads `list.body.items`, requires 200 and a list, and checks that no injection string became a code. Passes on main at c829b2d.
