# Lane: gates

- Goal: load and race scripts that prove the spec's concurrency and latency requirements on a running stack, plus the gate configuration for this app.
- Owns: `gates/auth.sh` `gates/auth.sh.example` `gates/README.md` `gates/gates.env` `gates/load/` `gates/gate.sh`
- Reads: docs/spec/SPEC.md (Non-functional requirements; "The tests hammer this part"; Idempotency; Check-in; Ledger), docs/spec/contract.md, gates/README.md, gates/gate.sh (how load scripts and auth.sh are called), gates/load/*.example.
- Acceptance: `gates/gate.sh load-local` against a worktree stack runs every script; each race script fails on a violated invariant and passes on a correct app. Scripts exist for: oversell (many buyers, few units, then count tickets and holds), same Idempotency-Key concurrency (one order), double payment (one ledger entry, one set of tickets), double check-in (one 200), concurrent refund plus purchase (ledger summary equals sums), last-owner mutual demotion (one owner left), and p95 under 500 ms with 50 virtual users on the seeded dataset (100 events, 10,000 tickets, 5,000 ledger entries) over the routes SPEC.md lists, list routes at default limit.
- Out of scope: app code; tests/conformance/.
- Notes:
  - Seed through the public API only (register, org, events, ticket types, orders, payments, CSV import for bulk tickets), so the scripts work against any build. A seed script that takes too long for the gate may live beside the scripts and run once per stack.
  - `gates/auth.sh` prints one `Authorization: Bearer <token>` header line for the fuzz pass, registering a throwaway user against the given base URL.
  - Webhook-related load must point at a receiver host named in `WEBHOOK_ALLOWED_HOSTS` for that run; never weaken the private-address block.
  - Record nothing in docs/LOAD.md yourself; the standing gate lane on main produces those numbers.
- ADR: 0400-0449

## Follow-up T1 (from triage, testwriter.needs 1 and 2): conformance under the graders' environment
- Goal: the gate runs the conformance suite a second time against a boot that sets the variables the graders set, so webhook delivery, order expiry and waitlist promotion tests run instead of skipping.
- Owns: `gates/gate.sh` (the conformance step and a new step beside it), `gates/gates.env`.
- Reads: tasks/testwriter.needs.md (items 1 to 3), START-HERE.md "Gatehouse test env", gates/gate.sh `bare()` and `g_boot`.
- Acceptance: `gates/gate.sh all` keeps today's bare-boot conformance run unchanged, then boots again with `WEBHOOK_ALLOWED_HOSTS=localhost,host.docker.internal ORDER_HOLD_SECONDS=5 WEBHOOK_RETRY_BASE_SECONDS=1` and runs the suite with `WEBHOOK_ALLOWED_HOSTS` passed through to it, recorded as its own PASS/FAIL line; then runs `CONFORMANCE_RESTART=1 node --test tests/conformance/expiry/restart.test.ts` alone against that boot, also its own line. With no expiry or webhook tests present the new steps still pass. `make verify` green.
- Out of scope: app code, tests/conformance/, docker-compose.yml.
- Notes:
  - The first boot stays a bare `env -i` boot: it proves zero setup. Only the second boot gets the variables, the way the graders override them.
  - Never widen the private-address block: the exemption comes only from `WEBHOOK_ALLOWED_HOSTS` for that run.

## Follow-up T2 (from triage, testwriter.needs 5): no committed passwords in gate fixtures
- `gates/auth.sh` and `gates/auth.sh.example` hold literal passwords for the users the gate registers. The C-553 test skips `gates/`, but an outside secret scanner may flag them. Generate each password at run time (random per run) so no credential-shaped literal is committed. Same Owns as above.

## Triage answer to gates.needs 2 and 3 (12:40)
- `gates/auth.sh.example` and `gates/README.md` are now on the Owns line: generate the example's password at run time, and add the `graders-boot`, `conformance-graders` and `conformance-restart` rows and the `graders` command to the README table.

## Follow-up T3 (lead, 12:47): gitleaks scans only what ships
- `gitleaks git /src` walks every ref in the git dir, and worktrees share one, so another lane's branch or stash can fail anyone's land (identity hit an unreproducible "leaks found: 2"). Scan the full history of the commit under test and nothing else: `--log-opts=HEAD` (keep `--redact`, add `-v` so a finding's file and line, redacted, are in the log). Keep the "0 commits scanned" guard. Test it: a throwaway repo whose HEAD history is clean and a side branch that holds a secret passes; the same secret on HEAD's history fails. Same Owns.

## Twist 2 (Addendum B): race scripts
Contract: docs/spec/contract.md "Twist 2". Same Owns.
- `gates/load/race-transfer.js`: transfer vs check-in with the old code, transfer vs refund, transfer vs transfer of one ticket; exactly one winner each time, losers get the error SPEC.md "Races" names, never a 500.
- `gates/load/race-promo.js`: many users, one code with `max_redemptions` k: exactly k orders; one user with the same code on many keys: exactly one.
- `gates/load/race-seats.js`: overlapping seat requests on a seated type: each seat sold at most once, every response 201 or 409 `seat_unavailable`, no 500 or timeout.
- `gates/load/race-ledger.js`: add fees and tax (a ticket type with `fee_cents`, an event with `tax_rate_bps`) and check `gross = Σ payments`, `refunded = Σ refunds`, `net = gross - refunded`, and `fees_cents`/`tax_cents` against the orders.
