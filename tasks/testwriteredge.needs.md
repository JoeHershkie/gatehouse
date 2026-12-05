# testwriteredge needs

Failures found by the edge sweep (tests/conformance/edge/). Each entry: clause ids, the request, expected, got. The app is wrong in each case unless a dispute says otherwise.

## F1. C-092 lists are not oldest first when items are created at the same moment
- **Resolved:** the test passes on main at 36860b8 (edge run, 17:58).
- Test: `C-092 orders, ledger entries and tickets created at the same moment come back in created_at order` (edge/pagination.test.ts).
- Request: 12 concurrent `POST /api/events/{id}/orders`, then 12 concurrent pays; then `GET /api/me/orders`, `GET /api/orgs/{orgId}/orders`, `GET /api/orgs/{orgId}/ledger`, `GET /api/me/tickets`, `GET /api/orgs/{orgId}/events/{eventId}/attendees` with `limit=100`.
- Expected: SPEC.md "Items come back oldest first": each item's `created_at` is not earlier than the one before it.
- Got (on 152455e): every one of the five lists has an item whose `created_at` is earlier than the item before it, e.g. `/api/me/orders: item 8 (…32.466Z) comes before item 7 (…32.471Z)`; ledger, my tickets and attendees the same. The list order and the `created_at` shown disagree under concurrency (the timestamp looks taken at transaction start while the list is ordered by something else, or the reverse). Paging itself is consistent: no duplicates or gaps (the walk tests pass).

## F2. C-317 C-336 an order of more than 100 lines is refused even when its total is within max_per_order
- **Still failing** on main at 36860b8 (edge run, 17:58): same 400 `items: must not have more than 100 items`. Triage made it orders T6.
- Test: `C-317 C-336 C-287 an order split into 150 one-unit lines of one type, within max_per_order, is one order of 150` (edge/http.test.ts).
- Request: ticket type with `quantity` 1000 and `max_per_order` 1000; `POST /api/events/{id}/orders` with `items` = 150 copies of `{ticket_type_id, quantity: 1}` and a fresh `Idempotency-Key`.
- Expected: SPEC.md "Lines for the same ticket type are added together" and "Line order and how lines are split don't make a body different": the lines sum to 150, under `max_per_order`, so `201` with one order of 150 (the spec sets no cap on the number of lines).
- Got (on 21b9199): `400 {"error":{"code":"validation_error","message":"items: must not have more than 100 items"}}`. Refunds of 150 `ticket_ids` and orders of 150 `seats` are fine; only `items` is capped. A cap well above any legal total (for example the 1,000 a merged line can reach per type times the types of an event, or simply the 1 MB body limit) keeps the input bound without refusing a valid order.

## Assumptions (no spec text; the reading a literal test author would pick)
- A1. A cursor stays valid after items are removed: the next page continues after the last item seen, and a cursor with nothing left returns `200 {items: [], next_cursor: null}`, never 400 (the server issued it).
- A2. `limit=0.5`, `-0.5` and `-0` are "under 1", so 400. A limit that is not a number at all (`abc`, `1.5`, `1e2`) is only asserted to be a 4xx with the error body or a 2xx, never 5xx: the spec does not say which.
- A3. Keys that differ only in letter case are different Idempotency-Keys (the spec never says keys are case-insensitive), and a space inside a key is printable ASCII (0x20), so `a b` is a valid key.
- A4. Races at the expiry deadline: a payment and a rival order for the freed unit never both succeed; a cancel racing the expiry releases units, seats and redemptions once (remaining back to exactly the quantity, redemptions back to 0, one waiter promoted per unit). These follow from "Overselling ... even once", "max_redemptions must never be exceeded" and "Each released unit promotes one person".
- A5. A code whose only eligible ticket type is free still counts a redemption ("Each order with a code counts as one redemption"), and the order is free.
