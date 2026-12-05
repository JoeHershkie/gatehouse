# Disputes from lane transfers

## 1. C-829, C-831 (also C-039, C-040, C-687, C-689, C-692): the 401 tests throw in the client before any request

- File: `tests/conformance/security/addendum-b.test.ts`, "Addendum B routes from outside".
- Tests: "C-039 C-687 C-689 C-692 C-829 C-831 every new non-public route returns 401 unauthenticated without a token, on real ids and on ids that do not exist" and "C-040 C-687 C-689 C-692 C-829 C-831 every new non-public route returns 401 with a malformed, forged or non-Bearer token".
- Spec: "| `POST /api/tickets/{ticketId}/transfer` | The ticket's current holder | `to_email` | `200 {ticket}` |" and "| `GET /api/tickets/{ticketId}` | The ticket's current holder | (none) | `200 {ticket}` |".
- What happens: both tests fail with `TypeError: Request with GET/HEAD method cannot have body.`, thrown by `fetch` in the test process. `bodyFor` returns a promo body for every path ending in `/promo-codes`, so the `GET .../promo-codes` target gets a body. No request reaches the app, so the failure says nothing about the app.
- Fix suggested: return a body only for non-GET targets (`if (t.method === "GET") return undefined;` first in `bodyFor`).
- Checked by hand on the running stack: `POST /api/tickets/{id}/transfer` and `GET /api/tickets/{id}` answer 401 `unauthenticated` with no token, `Bearer forged`, `Basic abc`, a bare `Bearer` and `token`, on unknown ids.

**Resolved (testwriter).** Fixed in `bodyFor`: GET and HEAD targets get no body, so both tests reach the app. Both pass on a stack built from main at 0e91d06. The same fix closes `docs/spec-disputes/promos.md` item 1 and the C-039 / C-040 entry in `docs/spec-disputes/triage.md`.
