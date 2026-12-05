#!/usr/bin/env bash
# fanout.sh: after the contract lands on main, start the test writer and one builder per lane, each with
# scripts/lane.sh --bg. Lanes are read from origin/main only, as the tasks/<name>.md files whose name is
# [a-z0-9]+, leaving out README, twist, testwriter, lead, intake and DONE (and every .needs.md or .done.md).
# The testwriter never gets a builder.
#   scripts/fanout.sh [--dry-run]           testwriter + one builder per lane
#   scripts/fanout.sh --twist [--dry-run]   builder-twist for the lane on the first `Builder lane: <name>`
#                                           line of tasks/twist.md on origin/main
# --dry-run prints what lane.sh would start and starts nothing. MODEL and EFFORT pass through to lane.sh.
set -uo pipefail
die() { echo "fanout: $*" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
R="$(dirname "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)")"
dry=(); twist=""
for a in "$@"; do
  case "$a" in --dry-run) dry=(--dry-run) ;; --twist) twist=1 ;; *) die "unknown argument $a" ;; esac
done
git -C "$R" fetch -q origin || die "git fetch origin failed"
lanes="$(git -C "$R" ls-tree --name-only origin/main tasks/ | sed -n 's#^tasks/\([a-z0-9][a-z0-9]*\)\.md$#\1#p' \
  | grep -v -x -E 'README|twist|testwriter|lead|intake|DONE')"
[ -n "$lanes" ] || die "no builder lanes in tasks/ on origin/main: land the contract first"
echo "fanout: lanes on origin/main $(git -C "$R" rev-parse --short origin/main): $(echo $lanes)"

if [ -n "$twist" ]; then
  line="$(git -C "$R" show origin/main:tasks/twist.md 2>/dev/null | grep -m1 'Builder lane:')" \
    || die "no 'Builder lane: <name>' line in tasks/twist.md on origin/main (has the twist intake landed?)"
  tl="$(printf '%s\n' "$line" | sed -n -E 's/.*Builder lane:[[:space:]`*]*([a-z0-9]+).*/\1/p')"
  printf '%s\n' "$lanes" | grep -q -x -e "$tl" \
    || die "tasks/twist.md names '${tl}' ($line), which is not a builder lane. Start the right one by hand: scripts/lane.sh <lane> --prompt builder-twist --agent worker --bg"
  exec "$HERE/lane.sh" "$tl" --prompt builder-twist --agent worker --bg ${dry[@]+"${dry[@]}"}
fi

fail=""
"$HERE/lane.sh" testwriter --prompt testwriter --role testwriter --bg ${dry[@]+"${dry[@]}"} || fail="$fail testwriter"
for l in $lanes; do
  "$HERE/lane.sh" "$l" --prompt builder --agent worker --bg ${dry[@]+"${dry[@]}"} || fail="$fail $l"
done
[ -z "$fail" ] || die "not started:$fail"
