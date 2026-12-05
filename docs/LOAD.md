# Load and concurrency

The spec scores latency ("Under 50 concurrent clients, p95 latency stays under 500 ms on reads and order creation") and correctness under concurrent writes (overselling, double payment, double check-in, ledger balance). Both are measured on the running stack through the public HTTP API, by the k6 scripts in `gates/load/` ([ADR 0400](adr/0400-gates-race-and-latency-scripts.md)).

## Method

```bash
gates/gate.sh all                                   # clean clone, bare boot, then every script below
gates/gate.sh load-local http://localhost:8080      # the same scripts against a stack you already run
```

- **Dataset**, seeded in the script's `setup()` through the public API only (`gates/load/lib/seed.js`): one org with 100 published events, 10,000 tickets (5,000 bought and paid one at a time, 5,000 imported by CSV) and 5,000 ledger entries. A fresh org and throwaway users each run, so no credential is committed.
- **Latency** (`gates/load/latency.js`): 50 closed-loop virtual users for 45 seconds over the seven routes the spec lists, list routes at their default `limit`. All order creation hits one ticket type, the contended case. Every reply is checked by its body, not only its status. The gate fails if any route's p95 reaches 500 ms, any request fails or any check fails.
- **Races**: one script per invariant. Each round fires every conflicting request in one `http.batch`, then reads the final state back and checks what must hold for any interleaving.

| Script | Invariant checked after each round |
|---|---|
| `gates/load/race-oversell.js` | Never more units held than the quantity; every loser gets 409 `sold_out` |
| `gates/load/race-idempotency.js` | Concurrent requests with one key make exactly one order |
| `gates/load/race-double-pay.js` | Paying one order concurrently charges once and issues tickets once |
| `gates/load/race-double-checkin.js` | Two scanners, one code: exactly one 200 |
| `gates/load/race-ledger.js` | Under concurrent payments and refunds, `gross_cents` equals the paid orders and `refunded_cents` the voided tickets |
| `gates/load/race-last-owner.js` | Two owners demoting each other always leave one owner |

## Results

Gate run on `main` at commit b6373bd, 5 December 2026, 12:23 ET. Machine: Apple M1 Pro (10 cores, 16 GB), Docker on OrbStack with 10 CPUs and 10 GB. Other build stacks were running on the same Docker VM during this run, so these are upper bounds.

| Route | Median | p95 | p99 | Max | Target |
|---|---|---|---|---|---|
| Attendee list | 34.73ms | 174.21ms | 320ms | 626.44ms | p95 < 500ms |
| Order creation | 56.36ms | 242.68ms | 482.24ms | 980.44ms | p95 < 500ms |

Failed requests: 0.00% (0 of 51999).
Throughput: 848 requests/s.

Every race script passed: `race-oversell`, `race-idempotency`, `race-double-pay`, `race-double-checkin`, `race-ledger` and `race-last-owner`.

What made order creation fast enough: taking inventory in the same message as `COMMIT` cut its p95 from 7,992 ms to 237 ms in isolation ([ADR 0200](adr/0200-orders-locking-idempotency-expiry.md)).
