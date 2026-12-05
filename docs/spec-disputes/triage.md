# Disputes routed by triage

## C-143 in `security/routes.test.ts` contradicts C-052 when no allowed host is set

- File: `tests/conformance/security/routes.test.ts`, "staff get 403 forbidden on every owner-only route", with `tenant()` in `tests/conformance/lib/routes.ts`.
- When `WEBHOOK_ALLOWED_HOSTS` is empty, `tenant()` keeps the placeholder `webhookId` `00000000-0000-4000-8000-000000000001`, so the test sends staff to `DELETE /webhooks/{id that does not exist}` and expects 403. SPEC.md: "When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." That request is a 404, which C-052 and `orgs-members.test.ts` ("C-132 staff managing webhooks get 403", staff on `DELETE /webhooks/{GHOST}` expects 404) both assert.
- Since the 12:11 organiser answer, registration accepts a host that does not resolve (ambiguities.md). Asked: have `tenant()` always create a real webhook, using the allowed host when there is one and otherwise a made-up unresolvable host such as `https://hooks.gatehouse-test.example/x` (not a name that marks itself internal), so the staff 403 is tested on a webhook that exists.
