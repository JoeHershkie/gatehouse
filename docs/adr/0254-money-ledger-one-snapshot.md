# 0254. The ledger page and its summary are read in one statement

## Status
Accepted, 2026-12-05. Trigger: the holdout reports C-402 red at `fe10598` (lane task money, follow-up T4 of 16:15).

## Context
SPEC "Ledger": "At any moment, `gross_cents` equals the total of every order that was ever paid ... The tests check this after concurrent buying and refunding." The handler ran the page query and the summary query with `Promise.all` on the pool. Each took its own connection and its own snapshot. When a payment or refund committed between the two, one response carried entries that its own summary did not count, or a summary that counted entries the page did not show. A black-box script that read the whole ledger (one page) while 30 payments and 30 refunds ran saw this in 4 of 133 reads. After the writes stopped, every total was exact, so the bug shows only to a reader that runs during the race.

## Decision
The ledger route sends one statement: the three summary parts of ADR 0253 and the page are CTEs, and the result is the totals row `LEFT JOIN` the page, so an empty page still returns the totals. A Postgres statement reads one snapshot, so the page and the summary always describe the same moment. It is still one round trip on the p95 path.

## Alternatives rejected
- A `REPEATABLE READ READ ONLY` transaction around the two queries: correct, but it adds `BEGIN` and `COMMIT` round trips and runs the queries one after the other on the hot path.
- Computing the summary from the page: the summary must cover the whole scope on every page.

## Consequences
The totals repeat on every page row; the page holds at most `limit` rows, so the cost is small. A client that walks the pages while entries are still being written can still miss an entry whose transaction took its `seq` before an entry it has already read but committed after it. Once writes stop, a walk sees every entry. The spec checks the totals after the race, and every page's summary is exact at its own moment.

## Held by
`tests/db/money/ledger.test.ts`, "a ledger read while payments and refunds commit answers items and summary from one moment": four readers read the ledger while payments and refunds race, and every response's entries must sum to its own summary. It failed before the change (12 mismatched reads).
