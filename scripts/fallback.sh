#!/usr/bin/env bash
# fallback.sh: run one lane with a non-Claude agent in its own worktree, under the same rules.
#   scripts/fallback.sh codex  load-tests  "Read AGENTS.md and tasks/load-tests.md. Do the task. Land with scripts/land.sh."
# The non-interactive flags differ by CLI version. Codex flags checked against `codex exec --help`
# of codex-cli 0.169.0, which has no --full-auto: workspace-write sandbox, approvals by automatic
# review, and the repo's git dir writable so commits and land.sh work from the worktree. Not yet run
# with a real prompt. Cursor and Gemini flags are unchecked: run each once with a toy prompt.
set -euo pipefail
tool="$1"; lane="$2"; prompt="$3"
root="$(git rev-parse --show-toplevel)"
wt="$root/.claude/worktrees/$lane"
git fetch -q origin main
[ -d "$wt" ] || git worktree add -q "$wt" -b "lane-$lane" origin/main
cd "$wt"
mkdir -p "$root/transcripts"
log="$root/transcripts/$(date +%H%M)-$tool-$lane.log"
case "$tool" in
  codex)  codex exec --sandbox workspace-write --approve-for-me \
            --add-dir "$(git rev-parse --path-format=absolute --git-common-dir)" "$prompt" 2>&1 | tee "$log" ;;
  cursor) cursor-agent -p --force "$prompt" 2>&1 | tee "$log" ;;
  gemini) gemini --yolo -p "$prompt" 2>&1 | tee "$log" ;;
  *) echo "unknown tool $tool" >&2; exit 1 ;;
esac
