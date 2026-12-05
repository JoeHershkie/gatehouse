# events lane: requests for the lead

## N1. Over-long path parameter returns Fastify's own body (src/app.ts)
`GET /api/events/<400 x "a">` returns `414 {"error":"Bad Request","code":"FST_ERR_MAX_PARAM_LENGTH",...}`, which breaks the contract's error format ("every non-2xx"). The router raises it before `setErrorHandler`, so it needs Fastify's `frameworkErrors` option (or a larger `maxParamLength` plus a 404) in `src/app.ts`. Reading I would pick: 404 `not_found` (no resource has such an id). Every lane's routes are affected.

## N2. NUL bytes in path ids or query values become 400 in every lane (src/shared/)
Postgres refuses `\u0000` in text parameters (SQLSTATE 22021), and the error handler maps class 22 to 400 `validation_error`. For an id no row can match, the spec answer is 404. `requireMember` in `src/shared/access.ts` hits this for `/api/orgs/%00/...` in every lane. The events lane guards its own params locally (`pathId` in `src/modules/events/routes.ts`); a shared fix would be `pathParams` (src/shared/route.ts) throwing `notFound()` for a value containing `\u0000`, after which the events lane drops its local guard.

## N3. Readings the events lane chose where the spec is silent (for ambiguities.md / DECISIONS.md)
- `description` may be omitted on create (stored as `""`); `title`, `timezone`, `starts_at_local`, `ends_at_local` are required. A literal test author who omits `description` in a fixture still gets 201; one who tests "missing title" still gets 400.
- Local times are `YYYY-MM-DDTHH:mm`; a trailing `:00` seconds is accepted and echoed back without it. Any offset or `Z` is 400 `validation_error` ("no offset").
- `timezone` must be an IANA name (letters first, so `+03:00` style offsets are 400); stored exactly as sent.
- `sales_start` / `sales_end`: ISO 8601 date-times; an offset is converted to UTC, no offset is read as UTC, `null` means omitted (on PATCH, `null` clears it). If both are set, `sales_end <= sales_start` is 400 `validation_error`.
- Strings: `title` and ticket type `name` 1 to 200 characters and not blank; `description` up to 10,000.
- PATCH 400 checks (including a resulting `ends_at <= starts_at` or sales window) run before 409 `event_cancelled` and `quantity_below_sold`, per the contract's precedence.
- Publish ignores any body.

## N4. ADR index (docs/adr/README.md)
Please add `0150-events-local-time-resolution.md` to the events table: "Wall-clock event times resolved by probing the zone's offsets; edits lock the event row".

## N5. 413 on an oversize JSON body sometimes resets the connection (src/app.ts)
Conformance `C-047 C-082 a JSON body over 1 MB is 413 payload_too_large on every JSON body route` fails with `fetch failed: ECONNRESET` / `UND_ERR_SOCKET`. Reproduced on several routes (1 in 3 posts of a 2.2 MB body to `/api/orgs/x/events` with a valid token): Fastify answers 413 from the body parser and closes the socket while the client is still uploading. It is not route-specific; the handler never runs. Likely fix in `src/app.ts`: let the parser drain the rest of the request (or answer 413 from Content-Length before reading and keep the connection open), so the client reads the 413.

## N6. Conformance failures seen from the events worktree that belong to other lanes (for routing)
- `C-557 huge strings are 400 or stored, never 5xx`: check-in with a long `code` returns 400 where the test expects 404 (lane door).
- `C-143 ... staff get 403 forbidden on every owner-only route`: `DELETE /api/orgs/{orgId}/webhooks/{id}` returns 404 to staff (lane webhooks, not yet on main when run).
