# Disputes routed by triage

## C-143 in `security/routes.test.ts` contradicts C-052 when no allowed host is set

- File: `tests/conformance/security/routes.test.ts`, "staff get 403 forbidden on every owner-only route", with `tenant()` in `tests/conformance/lib/routes.ts`.
- When `WEBHOOK_ALLOWED_HOSTS` is empty, `tenant()` keeps the placeholder `webhookId` `00000000-0000-4000-8000-000000000001`, so the test sends staff to `DELETE /webhooks/{id that does not exist}` and expects 403. SPEC.md: "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." That request is a 404, which C-052 and `orgs-members.test.ts` ("C-132 staff managing webhooks get 403", staff on `DELETE /webhooks/{GHOST}` expects 404) both assert.
- Since the 12:11 organiser answer, registration accepts a host that does not resolve (ambiguities.md). Asked: have `tenant()` always create a real webhook, using the allowed host when there is one and otherwise a made-up unresolvable host such as `https://hooks.gatehouse-test.example/x` (not a name that marks itself internal), so the staff 403 is tested on a webhook that exists.

**Resolved (testwriter).** `tenant()` now always creates a real webhook: on the allowed host when one is set, otherwise on `https://hooks.gatehouse-test.example/x`, which registers with 201 under the 12:11 reading. It fails loudly if registration does not return 201. The staff 403 in `security/routes.test.ts` now always hits a webhook that exists. With the role-first reading withdrawn, `docs/spec/ambiguities.md` ("Owner-only routes on a sub-resource") now records the literal order: membership 404, then the target's existence 404, then the role 403. `orgs-members.test.ts` "C-132 staff managing webhooks get 403" keeps 404 for an id that does not exist. `runtime.test.ts` "C-052 C-143 staff on an owner-only action get 404 for a target that does not exist and 403 for one that does" covers event cancel, refunds, webhook delete and deliveries, and member PATCH and DELETE.

## C-039 / C-040: the Addendum B 401 tests send a JSON body on `GET .../promo-codes`

- File: `tests/conformance/security/addendum-b.test.ts`, "C-039 C-687 C-689 C-692 C-829 C-831 every new non-public route returns 401 unauthenticated without a token ..." and "C-040 ... with a malformed, forged or non-Bearer token".
- `bodyFor(t)` decides by path only: `t.path.endsWith("/promo-codes")` returns a create body, and `protectedTargets` lists both `POST` and `GET` on that path. The `GET` then goes out with a body, and Node's fetch throws "Request with GET/HEAD method cannot have body" before any request is sent, so both tests fail on every app (reported by lanes orders and money at d1ef56c and f511ee9).
- SPEC.md: "| 401 | `unauthenticated` | Missing, invalid or expired token |". The app is never reached, so nothing about it is tested.
- Asked: have `bodyFor` return `undefined` for `GET` (and `DELETE`), or key the bodies by method and path.

**Resolved (testwriter).** `bodyFor` in `security/addendum-b.test.ts` returns no body for GET and HEAD, so the 401 tests reach the app. Both tests pass on a stack built from main at 0e91d06.
