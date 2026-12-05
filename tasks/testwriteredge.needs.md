# testwriteredge needs

Failures found by the edge sweep (tests/conformance/edge/). Each entry: clause ids, the request, expected, got. The app is wrong in each case unless a dispute says otherwise.

## F1. C-092 lists are not oldest first when items are created at the same moment
- Test: `C-092 orders, ledger entries and tickets created at the same moment come back in created_at order` (edge/pagination.test.ts).
- Request: 12 concurrent `POST /api/events/{id}/orders`, then 12 concurrent pays; then `GET /api/me/orders`, `GET /api/orgs/{orgId}/orders`, `GET /api/orgs/{orgId}/ledger`, `GET /api/me/tickets`, `GET /api/orgs/{orgId}/events/{eventId}/attendees` with `limit=100`.
- Expected: SPEC.md "Items come back oldest first": each item's `created_at` is not earlier than the one before it.
- Got (on 152455e): every one of the five lists has an item whose `created_at` is earlier than the item before it, e.g. `/api/me/orders: item 8 (…32.466Z) comes before item 7 (…32.471Z)`; ledger, my tickets and attendees the same. The list order and the `created_at` shown disagree under concurrency (the timestamp looks taken at transaction start while the list is ordered by something else, or the reverse). Paging itself is consistent: no duplicates or gaps (the walk tests pass).

## Assumptions (no spec text; the reading a literal test author would pick)
- A1. A cursor stays valid after items are removed: the next page continues after the last item seen, and a cursor with nothing left returns `200 {items: [], next_cursor: null}`, never 400 (the server issued it).
- A2. `limit=0.5`, `-0.5` and `-0` are "under 1", so 400. A limit that is not a number at all (`abc`, `1.5`, `1e2`) is only asserted to be a 4xx with the error body or a 2xx, never 5xx: the spec does not say which.
