---
name: gates
description: Run and triage the security, load and clean-clone boot gates. Use after every feature slice, after every spec twist, before every push, and whenever asked "is it safe to submit".
---
# Gates

The judges clone the repo, run `docker compose up`, then attack it and load it. These gates do the same thing first. A gate result is evidence; your own reading of the code is not.

## Commands
- `gates/gate.sh fast` : static scans on the working tree (Semgrep, Gitleaks, Trivy). Run after every change set.
- `gates/gate.sh all` : static, then a clean clone of committed HEAD booted with `docker compose up --wait` in an empty environment, the conformance suite run against it, restarted once on its existing volumes, then fuzzed (Schemathesis), loaded (k6) and scanned (ZAP). Commit first: uncommitted files are not tested.
- `gates/gate.sh boot|fuzz|zap|load` : one gate. `fuzz|zap|load` hit whatever is already running on the port.
- `gates/gate.sh load-local [base-url]` : the k6 scripts against a stack you already run, such as your worktree's (default `$BASE_URL` from `scripts/wt-env.sh`).
- From a worktree, `boot`, `suites` and `all` use their own compose project, clone path and port, so lanes can run them at once. Only the main checkout boots on the spec's port with a fully empty environment.
- Optional in `gates/gates.env`: `GATE_ABUSE_CMD` (abuse suite against the boot), `GATE_FUZZ_ADMIN_HEADER` (a second fuzz pass as admin), `GATE_FUZZ_EXCLUDE_CHECKS` with a required `GATE_FUZZ_EXCLUDE_REASON`, `GATE_FUZZ_WORKERS` (default 1).
- Fuzz is advisory: only a 5xx, a crash or an unloadable schema fails it. Every other finding shows as WARN with its operation in `gates/out/fuzz.log`; read each one, fix the app when the spec agrees with Schemathesis, otherwise add a line with a reason to `gates/fuzz-known-fp.txt`. `GATE_FUZZ_STRICT=1` fails on any finding (use it for the freeze run if time allows).
- Result: `gates/out/summary.txt`, full logs in `gates/out/<gate>.log`. Exit 0 only if nothing FAILed.

## Rules
1. Never weaken a gate to get green: no deleting checks, raising thresholds, excluding paths, or `|| true`. If a finding is a true false positive, suppress that one finding inline with a one-line reason.
2. Fix order: boot, then fuzz 5xx and auth findings, then race/load, then static HIGH/CRITICAL, then ZAP warnings.
3. Every fixed finding gets a regression test in the normal test suite before the fix.
4. Zero setup is a gate: `boot` runs compose with an empty environment (no exported variables, no `.env`) and `all` then runs the conformance suite (and the holdout, if `GATE_HOLDOUT_CMD` is set) against it with only `BASE_URL`. A required secret gets the spec's value, a committed default the graders can know, or a value generated and persisted at first boot. Never fix a finding by making boot depend on an untracked value; record the conflict in `docs/spec/ambiguities.md` for Joey to ask the organisers, plus an ADR.
5. When a spec twist lands: update the OpenAPI document first, then add or extend `gates/load/race-*.js` for any new invariant, then build.

## Setup once the spec is known
- Set port, health path and OpenAPI location in `gates/gates.env`. Fuzz settings the spec needs (a disabled check, with its reason in a comment) go in `gates/schemathesis.toml`, which `gate.sh` passes with `--config-file`.
- If the API has auth, copy `gates/auth.sh.example` to `gates/auth.sh` so the gates run authenticated.
- The compose file must have a healthcheck on every long-running service, one-shot jobs (migrations, seed) wired with `depends_on: condition: service_completed_successfully` (the boot gate's `--wait` fails on a one-shot nothing depends on, even when it exits 0), and no dependency on any gitignored file such as `.env`. By hand, wait only on long-running services (`docker compose up -d --wait db app`) and run a one-shot job with `docker compose run --rm --build <job>`.
- Serve or commit an OpenAPI document. The fuzz gate is only as good as that document.

## Write these from the spec (the scanners cannot)
Abuse tests in the normal test suite, one per row:
- Every endpoint with no token, an expired or garbage token, and another user's token. Expect 401/403/404, never data.
- Every id in a path or body swapped for another user's id (IDOR), for reads, updates and deletes.
- Mass assignment: send `role`, `is_admin`, `owner_id`, `id`, `created_at`, `balance` in create and update bodies.
- Injection strings in every string field and query parameter: `' OR 1=1--`, `{"$gt":""}`, `<script>`, `../../etc/passwd`, `http://169.254.169.254/`.
- Wrong types, negative and huge numbers, empty and 1 MB strings, deep JSON, duplicate keys. Expect 4xx, never 5xx.
- Login brute force and any costly endpoint: confirm a rate limit or lockout exists.
- Error bodies leak no stack traces, SQL, or file paths. Passwords are hashed with argon2 or bcrypt. Secrets come from environment with working defaults in compose (zero setup, rule 4).

Race tests, one copy of `gates/load/race.js.example` per invariant, named `race-<invariant>.js` (the smoke test starts from `smoke.js.example`; `gate.sh` runs only `*.js`): anything that is counted, spent, reserved, unique, or moves through states. Each iteration sends its concurrent writers on one resource in one `http.batch`, then checks the replies against the final state; `teardown` cannot see per-request results. Variables named in `GATE_ENV_PASS` reach k6 as `__ENV`.

## Second opinion
After `all` is green, run `/security-review` on the diff. Treat each finding as a hypothesis: write a failing abuse test that proves it, or drop it.
