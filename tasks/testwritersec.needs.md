# testwritersec needs

## N1. owns_check.py refuses this lane its own Owns line (blocks every land)

`scripts/owns_check.py` hardcodes `lane != "testwriter"` for `tests/conformance/` and `lane not in ("testwriter", "intake")` for `docs/spec/`. This lane is `testwritersec`, and `tasks/testwritersec.md` says it owns `tests/conformance/tenancy/` and `docs/spec/clauses.json`. `scripts/land.sh` already accepts the branch for both (its `case` matches `*testwriter*`), but owns_check exits 5:

    land: OWNERSHIP tests/conformance/tenancy/matrix.ts: only the testwriter lane changes conformance tests

Request: in owns_check.py, use the same rule as land.sh, e.g. `"testwriter" not in lane` for tests/conformance/ and `not any(k in lane for k in ("testwriter", "intake"))` for docs/spec/, so the Owns line decides. The suite is committed and green locally on this branch (92/92 against my stack), waiting on this.
