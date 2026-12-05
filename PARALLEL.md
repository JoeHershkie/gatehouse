# Parallel work rules (include from CLAUDE.md, AGENTS.md and GEMINI.md)

These rules apply to every agent in this repo, whichever tool runs it.

## Shape of the day
0. **A lead session drains the queue, always.** From fan-out to freeze one lead session reads every `tasks/*.needs.md` and open `docs/audit/` finding on every land and answers each: done, refused with a reason, or made a task. A lane blocked on a lead file says so in its needs file and moves to other work.
1. **Contract first, one session.** Before any fan-out, a single lead session turns the spec into the contract: API schema, database migrations, shared types, error format, auth model, `docker-compose.yml`, the `make verify` gate, and `tasks/<lane>.md` for every lane. Nothing else runs in parallel until this lands.
2. **Fan out by ownership.** Each lane owns a disjoint set of paths. Two lanes never own the same file.
3. **Land small and often.** `scripts/land.sh` is the only way to main. No direct pushes, no force pushes, no merges by hand.
4. **Spec twist = contract change.** The intake updates the ledger, the contract and the affected `tasks/<lane>.md` and lands them, with `retired_tags_at_most` set so stale tests warn instead of failing; the testwriter rewrites them and lowers it to 0 (`spec-twist` skill). Lanes pick it up on their next land.

## Contract files (lead only)
The OpenAPI document (served by the app, or `docs/api/openapi.yaml` if the framework cannot), `db/migrations/`, `src/shared/`, `src/app.ts` (error handler, router options), `docker-compose.yml`, `Dockerfile`, `gates/gate.sh`, `gates/schemathesis.toml`, `package.json`, the lockfile, lint and TypeScript config, `Makefile`, `CLAUDE.md`, `PARALLEL.md`, `tasks/`. The lead also owns any file no lane's Owns line names.
A worker that needs one of these changed writes `tasks/<lane>.needs.md` and stubs locally. A new dependency is such a request.
The lead works in its own worktree on branch `lead`, never in the main checkout, which holds the log and transcripts. It reads every `tasks/*.needs.md` on every land.
The lead also writes `tasks/testwriter.md` for branch `lane-testwriter`, owning `tests/conformance/**`, `docs/spec/clauses.json`, `docs/spec-disputes/**` and `docs/TRACEABILITY.md`. The testwriter reads `docs/spec-disputes/` and `tasks/*.needs.md` on every fetch.
`scripts/land.sh` enforces ownership: a branch named `lane-<name>` may only change the paths on the Owns line of `tasks/<name>.md` (exit 5 otherwise). Whatever tool runs it, a branch changes `tests/conformance/` only if its name contains intake, testwriter, contract or twist, and `docs/spec/` only if its name contains one of those or lead (exit 5). Every lane also owns `tasks/<name>.needs.md`, `tasks/<name>.done.md`, its decision records `docs/adr/NNNN-<name>-*.md` and its disputes file.

## Disputes and decisions
- A lane that thinks a conformance test is wrong writes the clause id, the test title and the spec quote to `docs/spec-disputes/<lane>.md`. The testwriter answers under each entry and marks it resolved or rejected.
- A lane writes its decision records as `docs/adr/NNNN-<lane>-<slug>.md`, numbered from a range the lead gives on an `ADR:` line in `tasks/<lane>.md` (for example `0100-0199`), so numbers never collide. The lead keeps the index `docs/adr/README.md`, one table per lane.

## Contract changes
- When a shared type or schema changes, the lead edits only the lines the change forces in lane code and names each one (file and line) in the affected `tasks/<lane>.md`, so the lane is not surprised on its next rebase.
- Test data comes from shared builders in `src/shared/` (one function per entity with defaults), never from objects written out in each test, so a type change is fixed in one place.

## Hot files
Files every lane wants to touch (route registry, DI container, config, index/barrel files) cause most conflicts. Make them append-only or auto-discovered (one file per route in a directory that is globbed), so lanes add files instead of editing a shared one.

## Task file format (`tasks/<lane>.md`)
- Goal, in one sentence
- Owns: path globs this lane may edit
- Reads: contract sections it depends on
- Acceptance: the tests that must pass
- Out of scope
- Notes: constraints the lane must keep (an invariant, a limit, a seam it must call). Never name a library or dictate an implementation; the lane picks those, and a needed dependency goes through `tasks/<lane>.needs.md`.

## The gate
`make verify` must stay fast enough that main does not move while it runs. `scripts/land.sh` takes a lock in the git common dir, so lands on one machine run one at a time, and it rebases and gates in a throwaway worktree, so your tree is untouched until the push. Exit 2 is a real conflict; exit 6 is a dirty tree. It runs lint, type check and the fast tests. The slow suites (full integration, load, security scan) run on main in their own lane, and that lane files failures as new tasks.

## Local stacks
In a worktree, `source scripts/wt-env.sh` before starting a stack, so stacks do not collide on ports or project names. Wait only on long-running services (`docker compose up -d --wait db app`) and run one-shot jobs with `docker compose run --rm --build <job>`. Never `--wait` on a one-shot such as migrate: `--wait` fails when it exits, even with 0, unless another service depends on it. It claims a free app port per worktree, exports `CONFORMANCE_BASE_URL` and the worktree's `GATE_PORT`, and writes them to `.wt-env`, which the Makefile includes, so make targets keep them in a new shell. A database port is published only by an optional `docker-compose.dev.yml`, on 127.0.0.1, which the judges' bare `docker compose up` never loads.

## Waiting
Foreground `sleep` is blocked for headless agents. To wait for main, run a fetch loop in the background (`until git fetch -q origin main && <condition>; do sleep 60; done`) and carry on with other work.
