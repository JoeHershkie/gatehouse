# 0003. Default-deny routing and validation after access checks

## Status
Accepted, 2026-12-05 11:30. Trigger: initial spec.

## Context
"When a request has several problems, return the first that applies in this order: 401, 404, 403, 400, then 409." Framework schema validation runs before handlers, which would return 400 ahead of 404 and 403.

## Decision
Every route declares `auth`; anything not in the `PUBLIC_ROUTES` allowlist authenticates in `onRequest`, before the body is parsed, and a public route missing from the list stops the app from starting. Route schemas only describe the API in OpenAPI; handlers validate with `parse()` after their membership (404) and role (403) checks. Malformed JSON becomes a marker that `parse()` turns into 400 at that point.

## Alternatives rejected
- Framework validation with a custom error order: cannot know about 404 and 403, which need the database.

## Consequences
Each handler must call `parse()` before using the body; the types make an unparsed body `unknown`.

## Held by
`tests/db/app.test.ts` (401 before a bad body, allowlist refusal).
