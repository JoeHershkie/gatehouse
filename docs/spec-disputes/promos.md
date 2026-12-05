# Disputes from lane promos

## 1. C-039, C-040 (C-687, C-689, C-692): the 401 tests send a body on GET
- Tests: `tests/conformance/security/addendum-b.test.ts`, "C-039 C-687 C-689 C-692 C-829 C-831 every new non-public route returns 401 unauthenticated without a token, on real ids and on ids that do not exist" and "C-040 ... every new non-public route returns 401 with a malformed, forged or non-Bearer token".
- Failure: `TypeError: Request with GET/HEAD method cannot have body.`, thrown by the test's own `fetch` before any request leaves. `bodyFor()` returns a promo body for every target whose path ends in `/promo-codes`, including `GET /api/orgs/{orgId}/events/{eventId}/promo-codes`.
- Spec: "| `GET /api/orgs/{orgId}/events/{eventId}/promo-codes` | Owner, staff | (none) | `200` paginated list of promo codes |" (the body column says none).
- Ask: `bodyFor` returns undefined for GET targets. Checked by hand: `GET .../promo-codes` without a token, or with a bad token, is 401 `unauthenticated` on the running stack.

## 2. C-556 C-693 C-694 C-720: the injection test reads `data` from a paginated list
- Test: `tests/conformance/security/addendum-b.test.ts`, "C-556 C-693 C-694 C-720 injection strings as a promo code are 400 at creation and 400 invalid_promo_code on an order, never 5xx, and nothing is redeemed".
- Failure: `TypeError: Cannot read properties of undefined (reading 'every')` at `list.body.data.every(...)`; every assertion on the app's answers before it passed (400 `validation_error` at creation, 400 `invalid_promo_code` on the order).
- Spec: "Every list endpoint accepts `?limit=` ... and returns `{\"items\": [...], \"next_cursor\": \"...\" | null}`." and "`200` paginated list of promo codes".
- Ask: read `list.body.items`.
