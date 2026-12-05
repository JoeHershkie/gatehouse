#!/usr/bin/env bash
# land.sh: the only way work reaches main. Run from inside a worktree, on a task branch.
# One land at a time per machine: a mkdir lock in the git common dir, shared by every worktree
# (macOS has no flock). Under the lock it rebases a copy of the branch onto the remote main in a
# throwaway worktree, runs the gate there and pushes fast-forward only. Your own worktree is not
# touched until the push succeeds, so edits made meanwhile cannot cause a false conflict, and a
# gate that rewrites files (docs/TRACEABILITY.md) never dirties your tree. If the push is refused
# (a land from another machine), it rebases and gates again.
# Works the same for Claude Code, Codex, Cursor and Gemini sessions.
#
# Env: LAND_REMOTE (default origin), MAIN_BRANCH (default main), GATE_CMD (default "make verify"),
#      LAND_TRIES (default 15), LAND_LOCK_WAIT (seconds to wait for the lock, default 1800),
#      LAND_LOCK_STALE (seconds after which a held lock counts as stale, default 900)
# Exit: 0 landed, 1 error, 2 rebase conflict (rebase in your worktree, resolve, rerun), 3 gate failed,
#       4 gave up, 5 the branch (lane-<name>) changes files outside the Owns line of tasks/<name>.md, or any
#         branch changes docs/spec/ or tests/conformance/ without a role in its name (below),
#       6 dirty tree (uncommitted changes; not a conflict), 7 timed out waiting for the land lock
set -uo pipefail
REMOTE="${LAND_REMOTE:-origin}"
MAIN="${MAIN_BRANCH:-main}"
GATE="${GATE_CMD:-make verify}"
TRIES="${LAND_TRIES:-15}"
WAIT="${LAND_LOCK_WAIT:-1800}"
STALE="${LAND_LOCK_STALE:-900}"
GC="$(git rev-parse --path-format=absolute --git-common-dir)"
ORIG="$(git rev-parse --show-toplevel)"
cd "$ORIG"

if [ -d "$(git rev-parse --git-path rebase-merge)" ] || [ -d "$(git rev-parse --git-path rebase-apply)" ]; then
  echo "land: ERROR a rebase is in progress. Resolve it, run git rebase --continue, then rerun." >&2; exit 2
fi
branch="$(git rev-parse --abbrev-ref HEAD)"
if [ "$branch" = "$MAIN" ] || [ "$branch" = "HEAD" ]; then
  echo "land: ERROR run this from a task branch, not $branch" >&2; exit 1
fi
case "$branch" in mutation*) echo "land: ERROR $branch is a mutation worktree; it proves the suite bites and never lands" >&2; exit 1 ;; esac
# transcripts/ fills up from session hooks all day and is committed once at the end (render-transcripts.sh).
if [ -n "$(git status --porcelain -- . ':(exclude)transcripts')" ]; then
  echo "land: DIRTY TREE (not a conflict): commit, move or delete these files, then rerun." >&2
  git status --short -- . ':(exclude)transcripts' >&2; exit 6
fi

safe="$(printf '%s' "$branch" | tr -c 'A-Za-z0-9._-' '-')"
LOG="$GC/land-gate-$safe.log"
LOCK="$GC/land.lock"
TMPWT="${TMPDIR:-/tmp}/land-wt-$safe-$$"
held=0
cleanup() {
  cd "$ORIG" 2>/dev/null
  if [ -d "$TMPWT" ]; then git worktree remove --force "$TMPWT" >/dev/null 2>&1 || rm -rf "$TMPWT"; git worktree prune; fi
  if [ "$held" = 1 ]; then rm -rf "$LOCK"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

holder() { tr '\n' ' ' < "$LOCK/holder" 2>/dev/null; }
take_lock() {
  local waited=0 now mt pid host
  while ! mkdir "$LOCK" 2>/dev/null; do
    now="$(date +%s)"; mt="$(stat -f %m "$LOCK" 2>/dev/null || stat -c %Y "$LOCK" 2>/dev/null || echo "$now")"
    pid="$(sed -n 's/^pid=//p' "$LOCK/holder" 2>/dev/null)"; host="$(sed -n 's/^host=//p' "$LOCK/holder" 2>/dev/null)"
    if [ $((now - mt)) -gt "$STALE" ] || { [ -n "$pid" ] && [ "$host" = "$(hostname)" ] && ! kill -0 "$pid" 2>/dev/null; }; then
      echo "land: taking over a stale land lock ($(holder))"; rm -rf "$LOCK"; continue
    fi
    [ $((waited % 30)) = 0 ] && echo "land: waiting for the land lock, held by $(holder)"
    if [ "$waited" -ge "$WAIT" ]; then echo "land: ERROR waited ${WAIT}s for the land lock ($(holder))" >&2; exit 7; fi
    sleep 1; waited=$((waited + 1))
  done
  held=1
  printf 'pid=%s\nbranch=%s\nhost=%s\nsince=%s\n' "$$" "$branch" "$(hostname)" "$(date '+%F %T')" > "$LOCK/holder"
}
take_lock

i=1
while [ "$i" -le "$TRIES" ]; do
  cd "$ORIG"
  git fetch -q "$REMOTE" "$MAIN" || { echo "land: ERROR fetch failed" >&2; exit 1; }
  base="$(git rev-parse FETCH_HEAD)"
  if [ -d "$TMPWT" ]; then git worktree remove --force "$TMPWT" >/dev/null 2>&1; fi
  git worktree add -q --detach "$TMPWT" "$branch" || { echo "land: ERROR could not create $TMPWT" >&2; exit 1; }
  if [ -e "$ORIG/node_modules" ] && [ ! -e "$TMPWT/node_modules" ]; then ln -s "$ORIG/node_modules" "$TMPWT/node_modules"; fi
  cd "$TMPWT"
  if ! git rebase -q "$base" >/dev/null 2>&1; then
    files="$(git diff --name-only --diff-filter=U)"; git rebase --abort >/dev/null 2>&1
    echo "land: CONFLICT rebasing $branch onto $REMOTE/$MAIN. Files:" >&2; printf '%s\n' "$files" >&2
    echo "land: in your worktree run git fetch $REMOTE $MAIN && git rebase $REMOTE/$MAIN, resolve keeping BOTH intents, git rebase --continue, then rerun scripts/land.sh" >&2
    exit 2
  fi
  if [ "${branch#lane-}" != "$branch" ] && ! python3 scripts/owns_check.py "${branch#lane-}" "$base"; then
    echo "land: ERROR this branch changes files its lane does not own. Move those changes out, then rerun." >&2; exit 5
  fi
  # Any tool, any branch: only intake, testwriter, contract or twist branches change the conformance
  # suite; those and the lead's branch change docs/spec/.
  changed="$(git diff --name-only "$base"...HEAD)"
  case "$branch" in *intake*|*testwriter*|*contract*|*twist*) ;; *)
    if printf '%s\n' "$changed" | grep -q '^tests/conformance/'; then
      echo "land: ERROR $branch changes tests/conformance/; only a branch named for intake, testwriter, contract or twist may." >&2; exit 5
    fi
    case "$branch" in *lead*) ;; *)
      if printf '%s\n' "$changed" | grep -q '^docs/spec/'; then
        echo "land: ERROR $branch changes docs/spec/; only an intake, testwriter, contract, twist or lead branch may." >&2; exit 5
      fi ;;
    esac ;;
  esac
  if [ -z "$(git rev-list "$base"..HEAD)" ]; then echo "land: nothing to land: $branch has no commits beyond $REMOTE/$MAIN"; exit 0; fi
  new="$(git rev-parse HEAD)"
  echo "land: gate ($GATE) on $(git rev-parse --short HEAD), try $i"
  if ! bash -c "$GATE" > "$LOG" 2>&1; then
    echo "land: ERROR gate failed. Last lines (full log in $LOG):" >&2
    tail -n 30 "$LOG" >&2
    exit 3
  fi
  cd "$ORIG"
  if git push -q "$REMOTE" "$new:refs/heads/$MAIN" 2>/dev/null; then
    echo "land: OK $branch landed on $MAIN at $(git rev-parse --short "$new")"
    if ! git reset -q --keep "$new" 2>/dev/null; then
      echo "land: your uncommitted edits overlap the landed files, so $branch still points at its old commits. Run git rebase $REMOTE/$MAIN." >&2
    fi
    exit 0
  fi
  echo "land: main moved while the gate ran (a land from elsewhere), retrying"
  i=$((i + 1))
done
echo "land: ERROR gave up after $TRIES tries. Main is moving faster than the gate runs: shrink the gate or land smaller diffs." >&2
exit 4
