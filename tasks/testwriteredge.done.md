# testwriteredge done

- Landed: 77d51f1 and the edge commits after it through 36860b8, then 1bfa846 (password bounds in two-byte characters). All of the lane's tests are in `tests/conformance/edge/`.
- Run on main at 1bfa846, this worktree's stack: `tests/conformance/edge/*.test.ts` 82 of 82 pass (default 600 s hold); `tests/conformance/edge/expiry/` 8 of 8 pass (stack started with `ORDER_HOLD_SECONDS=5`, run with `ORDER_HOLD_SECONDS=5`).
- Sweep coverage, read against the rest of the suite so nothing is repeated: error precedence (precedence.test.ts), boundaries and unicode (text, sizes, passwords, http), pagination ties and cursors (pagination), email case (text: member add, CSV; seats-transfers: to_email; the rest were already in auth, attendees and transfers tests), expired holds and deadline races (expiry/), Addendum B money, promo, seat and transfer edges (money, promos, seats-transfers, waitlist).
- App findings: F1 (C-092 order under concurrency) and F2 (C-317 C-336 order lines over 100) are both fixed on main. Nothing open.
- Stubbed: nothing. Assumptions A1 to A5 stay in `tasks/testwriteredge.needs.md` for docs.
