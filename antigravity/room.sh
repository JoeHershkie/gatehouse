#!/usr/bin/env bash
# room.sh: the Gemini room. Gemini (Antigravity) never opens the build repo or a worktree. It works in
# ../gemini-room/ beside the repo, which holds only a read-only copy of docs/spec/, its rules and skills,
# the holdout suite and audit reports. Run every command from the build repo's main checkout.
#   antigravity/room.sh holdout       refresh the room for a holdout session; boot origin/main outside the
#                                     room (project gemini-target) and write its URL to .base_url
#   antigravity/room.sh audit         refresh the room and put a fresh clone of origin/main, remote removed, in app/
#   antigravity/room.sh land holdout  run the holdout on origin/main in worktree lead-gemini and land docs/audit/holdout.md
#   antigravity/room.sh land audit    land every audit/gemini-*.md not yet on main into docs/audit/
#   antigravity/room.sh sweep         copy Antigravity transcripts of room sessions into transcripts/antigravity/
#   antigravity/room.sh down          stop the gemini-target stack
# The holdout suite really lives in gemini-room/holdout; ../holdout is a symlink to it, so the gate's
# GATE_HOLDOUT_CMD=../holdout/run.sh and the Claude holdout lane keep working.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
R="$(dirname "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)")"
P="$(dirname "$R")"; W="$P/$(basename "$R")-wt"
ROOM="${GEMINI_ROOM:-$P/gemini-room}"
HOLDOUT="$P/holdout"
TARGET_SRC="${TMPDIR:-/tmp}/gemini-target-src"
# Test env for the holdout's own runs: a short order hold so expiry and waitlist-promotion tests can run, fast
# webhook retries, and the host-side receiver allowed through the private-address block (the graders do the
# same with their own receiver). The app's compose file must pass these through as ${VAR:-default}.
TEST_ENV=(ORDER_HOLD_SECONDS=20 WEBHOOK_RETRY_BASE_SECONDS=1 WEBHOOK_ALLOWED_HOSTS=host.docker.internal WEBHOOK_RECEIVER_HOST=host.docker.internal)
compose_check() { # warn when compose ignores the graders' env vars
  local cfg; cfg="$(env -i PATH="$PATH" HOME="$HOME" "${TEST_ENV[@]}" docker compose config 2>/dev/null)" || return 0
  printf '%s' "$cfg" | grep -q host.docker.internal \
    || echo "room: WARN docker compose config ignores WEBHOOK_ALLOWED_HOSTS from the environment; the graders set it, so tell the lead to use \${WEBHOOK_ALLOWED_HOSTS:-} (and the same for ORDER_HOLD_SECONDS, WEBHOOK_RETRY_BASE_SECONDS)" >&2
}
die() { echo "room: $*" >&2; exit 1; }

free_port() { local p="$1"; while nc -z 127.0.0.1 "$p" >/dev/null 2>&1; do p=$((p+1)); done; echo "$p"; }

refresh() {
  git -C "$R" fetch -q origin
  mkdir -p "$ROOM/audit" "$ROOM/transcripts" "$ROOM/.agents/skills"
  # The holdout lives in the room; ../holdout points at it.
  if [ -d "$HOLDOUT" ] && [ ! -L "$HOLDOUT" ]; then
    [ -e "$ROOM/holdout" ] && die "$HOLDOUT and $ROOM/holdout both exist; merge them by hand"
    mv "$HOLDOUT" "$ROOM/holdout"
  fi
  mkdir -p "$ROOM/holdout"; [ -L "$HOLDOUT" ] || ln -s "$ROOM/holdout" "$HOLDOUT"
  cp "$HERE/GEMINI.md" "$ROOM/GEMINI.md"
  rm -rf "$ROOM/.agents/skills/holdout" "$ROOM/.agents/skills/audit"
  cp -R "$HERE/skills/holdout" "$HERE/skills/audit" "$ROOM/.agents/skills/"
  # Read-only spec copy from origin/main (Gemini can't change the spec, and builders never see the room).
  [ -d "$ROOM/spec" ] && chmod -R u+w "$ROOM/spec" && rm -rf "$ROOM/spec"
  mkdir -p "$ROOM/spec"
  git -C "$R" archive origin/main docs/spec | tar -x -C "$ROOM/spec" --strip-components 2
  chmod -R a-w "$ROOM/spec"
  echo "room: spec from origin/main $(git -C "$R" rev-parse --short origin/main) -> $ROOM/spec (read-only)"
}

case "${1:-}" in
  holdout)
    refresh
    [ -d "$ROOM/app" ] && rm -rf "$ROOM/app"          # never any app source in the room during a holdout session
    "$0" down >/dev/null 2>&1 || true
    rm -rf "$TARGET_SRC" && git clone -q "$(git -C "$R" remote get-url origin)" "$TARGET_SRC"
    port="$(free_port 8790)"
    printf 'export %s\n' "${TEST_ENV[@]}" > "$ROOM/.target_env"
    (cd "$TARGET_SRC" && compose_check && env -i PATH="$PATH" HOME="$HOME" APP_PORT="$port" "${TEST_ENV[@]}" docker compose -p gemini-target up -d --build --wait) \
      && echo "http://localhost:$port" > "$ROOM/.base_url" && echo "room: app on http://localhost:$port (.base_url, API under /api; test env in .target_env)" \
      || { rm -f "$ROOM/.base_url"; echo "room: WARN origin/main did not boot; Gemini writes tests without running them" >&2; }
    echo "room: open $ROOM in Antigravity" ;;
  audit)
    refresh
    rm -rf "$ROOM/app" "$ROOM/.base_url"
    git clone -q "$(git -C "$R" remote get-url origin)" "$ROOM/app" && git -C "$ROOM/app" remote remove origin
    echo "room: fresh clone of origin/main in $ROOM/app (no remote). Open $ROOM in Antigravity" ;;
  down)
    [ -d "$TARGET_SRC" ] && (cd "$TARGET_SRC" && docker compose -p gemini-target down -v --rmi local) ; rm -f "$ROOM/.base_url" ;;
  land)
    WT="$W/lead-gemini"
    git -C "$R" fetch -q origin
    if [ ! -d "$WT" ]; then git -C "$R" worktree add -q -B lead-gemini "$WT" origin/main
    else [ -z "$(git -C "$WT" status --porcelain)" ] || die "$WT is dirty"; git -C "$WT" checkout -q -B lead-gemini origin/main; fi
    cd "$WT"
    case "${2:-}" in
      holdout)
        [ -x "$HOLDOUT/run.sh" ] || die "no executable $HOLDOUT/run.sh yet"
        set +e; source scripts/wt-env.sh; set -e
        export "${TEST_ENV[@]}"
        compose_check
        docker compose up -d --build --wait
        "$HOLDOUT/run.sh" || echo "room: WARN run.sh exited non-zero" >&2
        docker compose down -v
        [ -f docs/audit/holdout.md ] || die "run.sh wrote no docs/audit/holdout.md"
        cat docs/audit/holdout.md
        git add docs/audit/holdout.md
        git diff --cached --quiet && { echo "room: holdout result unchanged"; exit 0; }
        git commit -qm "Holdout (Gemini) result on $(git rev-parse --short origin/main)" ;;
      audit)
        mkdir -p docs/audit; n=0
        for f in "$ROOM"/audit/gemini-*.md; do
          [ -f "$f" ] || continue; [ -f "docs/audit/$(basename "$f")" ] && continue
          cp "$f" docs/audit/ && n=$((n+1))
        done
        [ "$n" -gt 0 ] || { echo "room: no new Gemini audit reports"; exit 0; }
        git add docs/audit && git commit -qm "Gemini audit: $n report(s)" ;;
      *) die "land holdout|audit" ;;
    esac
    scripts/land.sh ;;
  sweep) python3 "$HERE/sweep.py" "$ROOM" "$R/transcripts/antigravity" ;;
  *) sed -n '2,13p' "$0"; exit 1 ;;
esac
