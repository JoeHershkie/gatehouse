# events lane: done

Last code commit on main: 891e91c (PATCH with an empty JSON body is 400). Lane commits: e54b135, 2aabb71, ff43a20, 03f14a5, 0305c4d, 18c23ce, 891e91c, 073ad23.

## Acceptance
- Every conformance test naming a clause in "API: events and ticket types" (except cancel, lane money) and the event permission cells passes against this worktree's stack: events, timezones, ticket-types, orgs-members, load/events, runtime, event-cancel and security files, 226 of 229. The fast suite runs 604 tests. My lane's public event list and detail meet the p95 latency limit (C-540, C-541).
- `make verify` passes on every land.
- Unit tests prove the DST gap (400 `invalid_local_time`) and the overlap (earlier instant) for America/Toronto and Europe/London, plus Sydney, Lord Howe and Apia (`tests/unit/events/localtime.test.ts`).
- Database tests: `tests/db/events/routes.test.ts` (routes, precedence, pagination, cancelled-event 409s, NUL ids, empty PATCH bodies) and `tests/db/events/concurrency.test.ts` (lowering quantity under concurrent reservations).

## Still failing, owned elsewhere (see tasks/events.needs.md)
- C-047 C-082 413 for JSON bodies over 1 MB: the connection is sometimes reset (src/app.ts, N5).
- C-557 a long check-in `code` gives 400, where 404 is expected (door).
- C-143 staff deleting a webhook gets 404, where 403 is expected (webhooks).
- C-536 C-546 order creation p95 of 1305 ms in the full fast suite on a laptop (orders; the other load tests ran beside it).
- Fastify's 414 for an over-long path param is outside the error format (src/app.ts, N1).

## Stubbed locally
- NUL bytes in path ids are guarded in `pathId` in `src/modules/events/routes.ts` until a shared fix lands (N2).
