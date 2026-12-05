# Lane: gates

- Goal: load and race scripts that prove the spec's concurrency and latency requirements on a running stack, plus the gate configuration for this app.
- Owns: `gates/auth.sh` `gates/gates.env` `gates/load/`
- Reads: docs/spec/SPEC.md (Non-functional requirements; "The tests hammer this part"; Idempotency; Check-in; Ledger), docs/spec/contract.md, gates/README.md, gates/gate.sh (how load scripts and auth.sh are called), gates/load/*.example.
- Acceptance: `gates/gate.sh load-local` against a worktree stack runs every script; each race script fails on a violated invariant and passes on a correct app. Scripts exist for: oversell (many buyers, few units, then count tickets and holds), same Idempotency-Key concurrency (one order), double payment (one ledger entry, one set of tickets), double check-in (one 200), concurrent refund plus purchase (ledger summary equals sums), last-owner mutual demotion (one owner left), and p95 under 500 ms with 50 virtual users on the seeded dataset (100 events, 10,000 tickets, 5,000 ledger entries) over the routes SPEC.md lists, list routes at default limit.
- Out of scope: app code; tests/conformance/.
- Notes:
  - Seed through the public API only (register, org, events, ticket types, orders, payments, CSV import for bulk tickets), so the scripts work against any build. A seed script that takes too long for the gate may live beside the scripts and run once per stack.
  - `gates/auth.sh` prints one `Authorization: Bearer <token>` header line for the fuzz pass, registering a throwaway user against the given base URL.
  - Webhook-related load must point at a receiver host named in `WEBHOOK_ALLOWED_HOSTS` for that run; never weaken the private-address block.
  - Record nothing in docs/LOAD.md yourself; the standing gate lane on main produces those numbers.
- ADR: 0400-0449
