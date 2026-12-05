#!/usr/bin/env bash
# lane.sh: start one headless Claude Code session in a lane's worktree, under the hackathon profile.
#   scripts/lane.sh <lane> [--prompt NAME|FILE] [--agent NAME] [--role testwriter|intake|none] [--spec FILE]
#                   [--freeze HH:MM] [--model ID] [--effort LEVEL] [--bg] [--dry-run]
#   scripts/lane.sh <lane> --stop     stop that lane's running session (and the commands it started)
#   scripts/lane.sh --status          every lane's session: running or ended, its log and the log's last line
#   scripts/lane.sh --stop-all        stop every running session
# Worktrees live in ../<repo>-wt/ beside the main checkout. A builder lane (a tasks/<lane>.md name, [a-z0-9]+)
# gets ../<repo>-wt/<lane> on branch lane-<lane>. `lead` and `lead-<x>` are lead worktrees on a branch of the
# same name: land.sh owns-checks only lane-* branches and lets a branch named for lead change docs/spec/.
# A missing worktree is created from origin/main. An idle one (clean, nothing unlanded) is moved to origin/main;
# one with local work is left as it is for the session to rebase. One session per worktree at a time.
# Defaults: lane testwriter: prompt testwriter, role testwriter. lead*: role intake, --prompt required.
#   Any other lane: prompt builder, agent worker. MODEL (claude-opus-5-5) and EFFORT (high) come from the
#   environment or the flags. The profile is ~/.claude-hackathon (HACKATHON_CONFIG_DIR overrides).
# Prompts: scripts/prompts/<name>.txt, with scripts/prompts/_rules.txt appended. Placeholders filled here:
#   {LANE} {BRANCH} {WT} {REPO} {LOGS} {HOLDOUT} {SPEC} (--spec, required when the prompt names it) {FREEZE} (--freeze).
# Log: ../<repo>-wt/_logs/<lane>-<prompt>.log, appended: a start line, the session's final message, an end line
#   with the exit code. After the session ends its transcript is swept into the main checkout's transcripts/raw.
set -uo pipefail
die() { echo "lane: $*" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
R="$(dirname "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)")"
W="$(dirname "$R")/$(basename "$R")-wt"
LOGS="$W/_logs"
CFG="${HACKATHON_CONFIG_DIR:-$HOME/.claude-hackathon}"
MODEL="${MODEL:-claude-opus-5-5}"
EFFORT="${EFFORT:-high}"

stop_pid() { pkill -TERM -P "$1" 2>/dev/null; kill -TERM "$1" 2>/dev/null; }
status() {
  local f pid log state
  for f in "$LOGS"/*.pid; do
    [ -f "$f" ] || { echo "no sessions started yet ($LOGS)"; return; }
    pid="$(sed -n 1p "$f")"; log="$(sed -n 2p "$f")"
    if kill -0 "$pid" 2>/dev/null; then state="running pid $pid"; else state="ended"; fi
    printf '%-14s %-18s %s\n    %s\n' "$(basename "$f" .pid)" "$state" "$log" "$(tail -n 1 "$log" 2>/dev/null | cut -c1-160)"
  done
}
case "${1:-}" in
  ""|-h|--help) sed -n '2,20p' "$0"; exit 0 ;;
  --status) status; exit 0 ;;
  --stop-all)
    for f in "$LOGS"/*.pid; do [ -f "$f" ] && kill -0 "$(sed -n 1p "$f")" 2>/dev/null && { echo "stopping $(basename "$f" .pid)"; stop_pid "$(sed -n 1p "$f")"; }; done
    exit 0 ;;
esac

lane="$1"; shift
echo "$lane" | grep -q -x -E '[a-z0-9]+|lead-[a-z0-9]+' || die "lane name '$lane' must be [a-z0-9]+ (a tasks/<lane>.md name) or lead-<word>"
case "$lane" in lead|lead-*) branch="$lane"; kind=lead ;; *) branch="lane-$lane"; kind=lane ;; esac
pidf="$LOGS/$lane.pid"
prompt_arg=""; agent=""; role="unset"; spec=""; freeze=""; bg=""; dry=""; stop=""
while [ $# -gt 0 ]; do
  case "$1" in
    --prompt) prompt_arg="${2:?--prompt needs a name}"; shift 2 ;;
    --agent) agent="${2:?--agent needs a name}"; shift 2 ;;
    --role) role="${2:?--role needs testwriter, intake or none}"; shift 2 ;;
    --spec) spec="${2:?--spec needs a file}"; shift 2 ;;
    --freeze) freeze="${2:?--freeze needs a time}"; shift 2 ;;
    --model) MODEL="${2:?}"; shift 2 ;;
    --effort) EFFORT="${2:?}"; shift 2 ;;
    --bg) bg=1; shift ;;
    --dry-run) dry=1; shift ;;
    --stop) stop=1; shift ;;
    *) die "unknown argument $1 (see scripts/lane.sh --help)" ;;
  esac
done

if [ -n "$stop" ]; then
  [ -f "$pidf" ] && kill -0 "$(sed -n 1p "$pidf")" 2>/dev/null || die "no running session for $lane"
  stop_pid "$(sed -n 1p "$pidf")"; echo "lane: stopped $lane (pid $(sed -n 1p "$pidf"))"; exit 0
fi

if [ -z "$prompt_arg" ]; then
  case "$lane" in testwriter) prompt_arg=testwriter ;; lead|lead-*) die "a lead worktree needs --prompt (lead-kickoff, lead-queue, lead-fix, lead-twist, auditor, security, docs, holdout)" ;; *) prompt_arg=builder ;; esac
fi
if [ "$role" = unset ]; then
  case "$lane" in testwriter) role=testwriter ;; lead|lead-*) role=intake ;; *) role="" ;; esac
fi
[ "$role" = none ] && role=""
case "$role" in ""|testwriter|intake) ;; *) die "--role must be testwriter, intake or none" ;; esac
[ "$lane" = testwriter ] && [ "$role" != testwriter ] && echo "lane: WARNING the testwriter lane is running without SPEC_ROLE=testwriter" >&2
if [ -z "$agent" ] && [ "$kind" = lane ] && [ "$lane" != testwriter ]; then agent=worker; fi
if [ -f "$prompt_arg" ]; then pfile="$prompt_arg"; else pfile="$HERE/prompts/$prompt_arg.txt"; fi
[ -f "$pfile" ] || die "no prompt $prompt_arg (looked for $pfile)"
pname="$(basename "$pfile" .txt)"
if [ -n "$spec" ]; then
  spec="${spec/#\~/$HOME}"; [ -f "$spec" ] || die "no spec file $spec"
  spec="$(cd "$(dirname "$spec")" && pwd)/$(basename "$spec")"
fi
wt="$W/$lane"
log="$LOGS/$lane-$pname.log"

prompt="$(LANE="$lane" BRANCH="$branch" WT="$wt" REPO="$R" LOGS="$LOGS" HOLDOUT="$(dirname "$R")/holdout" \
  SPEC="$spec" FREEZE="${freeze:-not set: run until Joey stops you}" python3 - "$pfile" "$HERE/prompts/_rules.txt" <<'PY'
import os, re, sys
text = open(sys.argv[1]).read().rstrip("\n")
if os.path.isfile(sys.argv[2]):
    text += "\n" + open(sys.argv[2]).read().rstrip("\n")
for k in ("LANE", "BRANCH", "WT", "REPO", "LOGS", "HOLDOUT", "SPEC", "FREEZE"):
    if os.environ[k]:
        text = text.replace("{" + k + "}", os.environ[k])
left = sorted(set(re.findall(r"\{[A-Z]+\}", text)))
if left:
    sys.exit("lane: the prompt needs " + " ".join(left) + (" (pass --spec FILE)" if "{SPEC}" in left else ""))
print(text)
PY
)" || exit 1

if [ -f "$pidf" ] && kill -0 "$(sed -n 1p "$pidf")" 2>/dev/null; then
  die "$lane already has a running session (pid $(sed -n 1p "$pidf"), log $(sed -n 2p "$pidf")). Wait for it, or scripts/lane.sh $lane --stop"
fi

if [ -n "$dry" ]; then
  if [ -d "$wt" ]; then echo "would use worktree $wt (branch $branch)"; else echo "would create worktree $wt on branch $branch from origin/main"; fi
  echo "would run: cd $wt && SPEC_ROLE=$role CLAUDE_CONFIG_DIR=$CFG claude -p <$pname prompt, $(printf '%s' "$prompt" | wc -c | tr -d ' ') chars>${agent:+ --agent $agent} --model $MODEL --effort $EFFORT --permission-mode auto${bg:+ (background)}"
  echo "log: $log"
  exit 0
fi

mkdir -p "$LOGS"
git -C "$R" fetch -q origin || die "git fetch origin failed in $R"
git -C "$R" rev-parse -q --verify origin/main >/dev/null || die "no origin/main yet: push the first commit"
if [ ! -d "$wt" ]; then
  if git -C "$R" show-ref -q --verify "refs/heads/$branch"; then
    git -C "$R" worktree add -q "$wt" "$branch" || die "could not add worktree $wt for existing branch $branch"
  else
    git -C "$R" worktree add -q -b "$branch" "$wt" origin/main || die "could not create worktree $wt"
  fi
  echo "lane: created $wt on $branch from origin/main"
elif [ -z "$(git -C "$wt" status --porcelain)" ] && [ -z "$(git -C "$wt" rev-list origin/main..HEAD)" ]; then
  git -C "$wt" merge -q --ff-only origin/main || die "could not move $wt to origin/main"
else
  echo "lane: $wt has local work; left as it is (the session rebases)"
fi

# Launched from inside a Claude Code session, the parent's CLAUDE* variables and API base URL would leak in.
unset_args=()
if [ -n "${CLAUDECODE:-}" ]; then
  for v in $(env | sed -n 's/^\(CLAUDE[A-Za-z0-9_]*\)=.*/\1/p') ANTHROPIC_BASE_URL; do unset_args+=(-u "$v"); done
fi

run() {
  local cpid rc
  echo "start $(date '+%F %T') lane=$lane branch=$branch wt=$wt prompt=$pname model=$MODEL effort=$EFFORT role=${role:-none} agent=${agent:-none} config=$CFG" >> "$log"
  ( cd "$wt" && exec env ${unset_args[@]+"${unset_args[@]}"} SPEC_ROLE="$role" CLAUDE_CONFIG_DIR="$CFG" \
      claude -p "$prompt" ${agent:+--agent "$agent"} --model "$MODEL" --effort "$EFFORT" --permission-mode auto ) \
    < /dev/null >> "$log" 2>&1 &
  cpid=$!
  printf '%s\n%s\n' "$cpid" "$log" > "$pidf"
  wait "$cpid"; rc=$?
  echo "end $(date '+%F %T') rc=$rc" >> "$log"
  (cd "$R" && env -u CLAUDE_PROJECT_DIR CLAUDE_CONFIG_DIR="$CFG" python3 .claude/hooks/capture_transcript.py --sweep >/dev/null 2>&1)
  return "$rc"
}

echo "lane: $lane on $branch in $wt: $pname, $MODEL/$EFFORT, SPEC_ROLE=${role:-none}${agent:+, agent $agent}"
echo "lane: log $log"
if [ -n "$bg" ]; then
  ( trap '' HUP; run ) > /dev/null 2>&1 &
  echo "lane: running in the background; scripts/lane.sh --status to check, scripts/lane.sh $lane --stop to stop"
  exit 0
fi
run; rc=$?
tail -n 20 "$log"
exit "$rc"
