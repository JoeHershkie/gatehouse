# Start here: the day's commands, in order

**Gatehouse facts:** freeze 7:00 PM ET (pushes after are ignored); port 8080, routes under `/api`, `GET /api/health` within 60 s; env defaults in `docker-compose.yml`; root `README.md`, `HARNESS.md`, `DECISIONS.md`; first commit after 10:45 with fresh history; repo public and link emailed before 7:00 PM. Speed points need 80% of hidden tests: once green, push and stop. The lead's priorities for never-practised areas are in KICKOFF.md, "This spec".

Why each step exists: [KICKOFF.md](KICKOFF.md). Before the day: everything under "Before leaving home" there, and the hackathon profile's auto mode rules (`autoMode.allow` in `~/.claude-hackathon/settings.json`) must cover the build repo, its worktrees and pushes to its GitHub remote; the rehearsal rules name only `hackathon-rehearsal*` folders and local bare remotes.

Every `scripts/lane.sh` session is one headless `claude -p` on `claude-opus-5-5` at high effort (`MODEL=` and `EFFORT=` override) under `~/.claude-hackathon`, in its own worktree in `$W`, logging to `$W/_logs/`. `scripts/lane.sh --status` lists them; `scripts/lane.sh <lane> --stop` stops one. A session's log holds its start line, its final report and its end line.

## 0. In every new terminal tab
```bash
NAME=<repo-name>; R=~/Developer/projects/$NAME; W=$R-wt; cd "$R" 2>/dev/null
```

## 1. 10:45: create the build repo
A plain copy with fresh history, not a clone: `git archive` carries no `.git`, so the harness history (rehearsal spec, twist, notes) never reaches the build repo, and the first commit is dated now, after 10:45, as the rules require (GitHub push times are checked). Check `git log` shows one commit before pushing.
```bash
mkdir "$R" && git -C ~/Developer/projects/hackathon-harness archive HEAD | tar -x -C "$R"
cd "$R" && rm -rf rehearsal && git init -q -b main && git add -A && git commit -qm "Harness, before kickoff"
gh repo create "$NAME" --private --source . --push      # --public instead if the rules want it public from the start
git fetch -q origin && git branch -q -u origin/main
```

## 2. Checks
```bash
CLAUDE_CONFIG_DIR=~/.claude-hackathon claude mcp list     # must print no servers
gates/gate.sh fast
```

## 3. Spec drops: start the lead
Save the spec verbatim outside the repo (copy it, then `pbpaste`), and start the lead in its worktree `$W/lead` (branch `lead`):
```bash
pbpaste > ~/Developer/projects/spec.md
scripts/lane.sh lead --prompt lead-kickoff --role intake --spec ~/Developer/projects/spec.md --bg
```
**Lead in the Claude desktop app instead (Joey's choice for today):** create the lead worktree, then in the desktop app Code tab open the folder `$W/lead`, pick Opus 5.5 with high effort, keep connectors off, run `/mcp` (must list no servers), and after the first reply check `ls "$R/transcripts/raw"` shows a new file. The app session does not get `SPEC_ROLE=intake` from lane.sh, so the spec guard would block its writes to `docs/spec/`: quit the Claude app, relaunch it from a terminal with `open --env SPEC_ROLE=intake -a Claude`, and have the lead run `echo $SPEC_ROLE` first: it must print `intake`. If it prints nothing, run the lead in a terminal instead (the interactive alternative above), where the variable is set on the command line.
```bash
git -C "$R" worktree add -q -b lead "$W/lead" origin/main
#   then paste: "Read scripts/prompts/lead-kickoff.txt and scripts/prompts/_rules.txt and do them. The spec is at ~/Developer/projects/spec.md. Your worktree is $W/lead on branch lead."
```
Ask the ambiguities in the room as soon as they appear: `cat "$W/lead/docs/spec/ambiguities.md"`. Interactive alternative, where you can type the organisers' answers in:
```bash
git -C "$R" worktree add -q -b lead "$W/lead" origin/main && cd "$W/lead"
SPEC_ROLE=intake CLAUDE_CONFIG_DIR=~/.claude-hackathon claude --model claude-opus-5-5
#   then: "Read scripts/prompts/lead-kickoff.txt and scripts/prompts/_rules.txt and do them. The spec is at ~/Developer/projects/spec.md."
```

## 4. Contract landed: fan out
When `scripts/lane.sh --status` shows the lead ended and its report says the contract landed (land.sh ran `make verify` green):
```bash
tail -n 30 "$W/_logs/lead-lead-kickoff.log"
scripts/fanout.sh --dry-run && scripts/fanout.sh                       # test writer + one builder per tasks/<lane>.md
scripts/lane.sh lead-queue --prompt lead-queue --freeze <HH:MM> --bg   # rule zero, at once; restart it if it ever ends
```
An organiser answer after fan-out: append it to `$W/lead-queue/tasks/organisers.needs.md`; the standing lead takes it on its next pass.

After each slice lands, gate main; on a failure, start the fix lead:
```bash
cd "$R" && git pull -q --ff-only && gates/gate.sh all 2>&1 | tee "$W/_logs/gate.log" | grep -E '^(PASS|FAIL|WARN) '
scripts/lane.sh lead --prompt lead-fix --bg
```
After the first green gate, the lower-priority standing lanes:
```bash
antigravity/room.sh land holdout                                    # Gemini's holdout (section G); Claude fallback if Antigravity is down: scripts/lane.sh lead-holdout --prompt holdout --role none --bg
scripts/lane.sh lead-audit --prompt auditor --agent spec-auditor --role none --bg
scripts/lane.sh lead-security --prompt security --bg
```
From then on gate with the holdout too: `GATE_HOLDOUT_CMD=../holdout/run.sh gates/gate.sh all`.

## 5. Twist
```bash
pbpaste > ~/Developer/projects/twist.md
scripts/lane.sh lead --prompt lead-twist --role intake --spec ~/Developer/projects/twist.md     # foreground: wait for its report
scripts/lane.sh testwriter --stop; scripts/lane.sh testwriter --prompt testwriter-twist          # foreground
scripts/fanout.sh --twist     # builder-twist for the lane on the "Builder lane:" line of tasks/twist.md
```
If a step says the worktree already has a running session, wait for it or `--stop` it. Gate main again when the builder lands.
A twist that changes the data model, auth model, a non-functional requirement (rate limits, tenancy) or API names: [big-twist playbook](.claude/skills/spec-twist/big-twists.md); the lead-twist prompt already points there. Once the intake lands, give Gemini the twist too: section G3, then a G2 audit at the next checkpoint.

## 6. Checkpoints and end game (fill in the freeze time: room question 1)
- Every hour: `cd "$R" && git pull -q --ff-only && cat docs/TRACEABILITY.md`. Failing clauses are the plan.
- Freeze minus 90: no new lane on a clause that has no failing test yet.
- Freeze minus 60, feature freeze: stop every builder not fixing a failing gate or conformance test (`scripts/lane.sh <lane> --stop`), copy the holdout in, start the docs pass and gate with no cache:
```bash
git -C "$R" fetch -q origin && git -C "$R" worktree add -q -b lead-freeze "$W/lead-freeze" origin/main && cd "$W/lead-freeze" && cp -RL ~/Developer/projects/holdout tests/holdout && git add tests/holdout && git commit -qm "Holdout suite at feature freeze" && scripts/land.sh
scripts/lane.sh lead-docs --prompt docs --bg
cd "$R" && git pull -q --ff-only && GATE_NO_CACHE=1 gates/gate.sh all 2>&1 | tee "$W/_logs/gate.log" | grep -E '^(PASS|FAIL|WARN) '
```
- Freeze minus 30: when the docs pass has landed, `make freeze` (strict docs, then every gate with no cache), stop all sessions, sweep transcripts (the secret scan fails the step) and land them, then boot a fresh clone like a judge (use the spec's port and health path):
```bash
cd "$R" && git pull -q --ff-only && make freeze 2>&1 | tee "$W/_logs/freeze.log" | tail -n 30
scripts/lane.sh --stop-all
scripts/render-transcripts.sh && git switch -q -c transcripts && git add transcripts && git commit -qm "Session transcripts" && scripts/land.sh && git switch -q main && git pull -q --ff-only
D=$(mktemp -d) && git clone -q "$(git -C "$R" remote get-url origin)" "$D/app" && (cd "$D/app" && env -i PATH="$PATH" HOME="$HOME" docker compose -p final up -d --build --wait && curl -fsS http://localhost:8080/api/health; echo; docker compose -p final down -v --rmi local); rm -rf "${D:?}"
```
- Speed: as soon as conformance and gates are green and the holdout is at or above the target, do the freeze-minus-30 and freeze-minus-10 steps right then; an earlier final commit scores higher. Do not keep polishing.
- Freeze minus 10 (7:00 PM ET hard): make the repo public, note the SHA, run the fresh-clone block once more, then Joey emails the link to the address in the spec with his name in the subject line. Open the repo URL in a private window first: a repo they cannot open cannot be scored.
```bash
cd "$R" && gh repo edit --visibility public --accept-visibility-change-consequences
git fetch -q origin && git rev-parse origin/main
```

## G. Gemini in Antigravity (holdout writer and second auditor)
Gemini never builds. It works in `~/Developer/projects/gemini-room/`, which holds only a read-only copy of `docs/spec/` from origin/main, its rules (`GEMINI.md`) and skills (`.agents/skills/holdout`, `audit`), the holdout suite (`holdout/`, which `~/Developer/projects/holdout` links to) and its reports (`audit/`). No app source is there during holdout work, and nothing in the room flows back except what `antigravity/room.sh land` copies: `docs/audit/holdout.md` (failing clause ids and counts) and `docs/audit/gemini-*.md`. Run every `room.sh` command from `$R`.

**Once, before 10:45** (sign-in, Gemini 4 Neon in the picker, and the empty `~/Developer/projects/gemini-room` folder were checked at 10:05): in Antigravity's sidebar, Projects, `+`, New Project, This Computer, Add Folder, pick `~/Developer/projects/gemini-room`. Every Gemini conversation below starts with that project's "New Conversation in Project" button. The permission chip by the send button is on Turbo (runs every command without asking): keep it, since the room holds no app code; Default asks before sensitive operations if you would rather watch.

**G1. Holdout, as soon as the contract lands (step 4, beside `fanout.sh`):**
```bash
cd "$R" && git pull -q --ff-only && antigravity/room.sh holdout     # refreshes the room, boots origin/main for it if it boots
```
In Antigravity: the gemini-room project's New Conversation in Project, model **Gemini 4 Neon** (its `>` submenu sets the thinking level: pick the highest; it defaults to Medium), then paste:
> Read GEMINI.md and use the holdout skill. The spec is in spec/; if .base_url exists, the app runs there. Write the whole suite and holdout/run.sh, run it, and finish with your report.

When it reports done, and again after each green gate: `antigravity/room.sh land holdout`. The standing lead routes each clause red here and green in tests/conformance/ to its builder, who rereads the clause, never the holdout. Gate with it too: `GATE_HOLDOUT_CMD=../holdout/run.sh gates/gate.sh all`.

**G2. Second audit, at each hourly checkpoint and at freeze minus 60:**
```bash
cd "$R" && git pull -q --ff-only && antigravity/room.sh audit       # fresh clone of origin/main in gemini-room/app, remote removed
```
New conversation in the gemini-room project (Gemini 4 Neon, highest thinking), paste:
> Read GEMINI.md and use the audit skill: boot app/ like a grader, attack it against spec/, write audit/gemini-<YYYY-MM-DD-HHMM>.md, then bring your stack down.

When it reports done: `antigravity/room.sh land audit`. The standing lead turns each finding into a failing test and a fix, as for the Claude auditor.

**G3. Twist:** after the lead's twist intake lands, `antigravity/room.sh holdout`, then in a new conversation paste:
> Read GEMINI.md. The spec in spec/ changed (twist). Use the holdout skill: add tests for every new or changed clause, fix tests the twist makes wrong, rerun, and report.

Then `antigravity/room.sh land holdout`.

**Transcripts:** `scripts/render-transcripts.sh` (freeze minus 30) runs `antigravity/room.sh sweep`, which copies every Antigravity conversation that touched the room from `~/.gemini/antigravity*/brain/` into `transcripts/antigravity/`, redacted, before the secret scan. After the first Gemini session, run `antigravity/room.sh sweep` once: if it says it found no room sessions, export each Gemini chat by hand (the chat's `...` menu, Export) as markdown into `~/Developer/projects/gemini-room/transcripts/`; the sweep copies those too.

**If Gemini runs out of usage** (the personal account is Google AI Pro): switch Antigravity to Joey's work account, which bills the API, and carry on in the same gemini-room project. Nothing else changes: the room, skills and holdout are files on disk, and transcripts stay in `~/.gemini/antigravity/brain/`. Only if Antigravity itself is unusable, fall back to the Claude holdout lane (step 4).

**Gatehouse test env:** `room.sh holdout` boots the room's app with `ORDER_HOLD_SECONDS=20`, `WEBHOOK_RETRY_BASE_SECONDS=1` and `WEBHOOK_ALLOWED_HOSTS=host.docker.internal` (written to `gemini-room/.target_env`), so the holdout can test expiry, waitlist promotion and webhook delivery to its own receiver, as the graders will with theirs. It warns if `docker compose config` ignores those variables: the graders set them, so the compose file must read `${VAR:-default}`.

**If Gemini strays:** it must never write in `$R` or `$W`. `git -C "$R" status --short` should stay clean; if it is not, `git -C "$R" checkout -- .` and tell Gemini to stay in the room. `antigravity/room.sh down` stops the app it booted for the holdout.
