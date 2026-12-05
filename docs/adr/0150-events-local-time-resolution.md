# 0150. Wall-clock event times resolved by probing the zone's offsets; edits lock the event row

## Status
Accepted, 2026-12-05 13:40. Trigger: initial spec.

## Context
"A local time that doesn't exist because of a DST jump forward (for example `2027-03-14T02:30` in Toronto) returns 400 `invalid_local_time`." "A local time that occurs twice because of a DST fall back resolves to the **earlier** occurrence." Luxon, our date library, silently moves a skipped time forward and resolves a repeated time to the later instant (`2027-11-07T01:30` in Toronto gives 06:30Z, not 05:30Z), so neither rule holds if we hand it the wall clock. "Editing, publishing or cancelling a cancelled event, or adding or editing its ticket types, returns 409 `event_cancelled`" must hold while a cancellation runs concurrently. "Lowering `quantity` below the number sold plus held returns 409 `quantity_below_sold`" must hold while orders reserve units concurrently.

## Decision
- A wall-clock time `w` is read as if it were UTC, then the zone's offset is sampled at `w` and at 12, 24 and 48 hours either side. Each sampled offset `o` gives a candidate instant `w - o`, kept only if the zone's offset at that instant really is `o`. No survivor means the time is in a gap: 400 `invalid_local_time`. Two survivors mean an overlap: the earlier is taken. This holds for half-hour shifts (Lord Howe) and whole skipped days (Apia, 2011).
- Local times are stored as sent (normalised to `YYYY-MM-DDTHH:mm`) beside the UTC instants. A PATCH recomputes both instants from the merged zone and local times and re-checks `ends_at > starts_at`.
- PATCH and publish lock the event row `FOR NO KEY UPDATE`; ticket type create and edit lock it `FOR SHARE`, so all of them wait for a running cancellation and then see `cancelled`, while ticket type inserts (a key-share lock on the event) never deadlock against them.
- A ticket type edit locks its row `FOR NO KEY UPDATE`, the lock order creation and payment use, and compares the new `quantity` with `reserved + issued` from that row. It never writes `reserved` or `issued`; the `ticket_types_no_oversell` CHECK backs it up.
- The public list is one indexed query per page (`events_published` or `events_org`), filtered by the slug in a subquery, so an unknown slug is an empty page. The detail is two indexed queries whatever the number of ticket types.

## Alternatives rejected
- Luxon's `DateTime.fromObject` plus a round-trip check: it detects the gap, but in an overlap it still has to be told which offset to use, so the probing is needed anyway.
- Storing only UTC and deriving local times on read: a later tz database update would change what organisers typed.
- `FOR UPDATE` on the event row: it conflicts with the key-share locks that ticket type and order inserts take, and deadlocks under load.

## Consequences
Resolving a time costs about ten offset lookups. A spec change to resolve overlaps to the later instant is a one-line change in `src/modules/events/localtime.ts`.

## Held by
`tests/unit/events/localtime.test.ts` (Toronto and London gaps and overlaps, Sydney, Lord Howe, Apia), `tests/unit/events/schemas.test.ts`, `tests/db/events/routes.test.ts`.
