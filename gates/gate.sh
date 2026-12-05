#!/usr/bin/env bash
# One-command gates. Usage: gates/gate.sh [selftest|fast|static|image|boot|suites|graders|fuzz|zap|load|load-local|all]
#   fast   = static scans on the working tree (run after every change)
#   selftest = checks the gitleaks step itself on throwaway repos (also the first step of `all`)
#   image  = build the app image from the working tree; Trivy scans it (HIGH, CRITICAL), it must not run as root,
#            every built compose service is read-only with no capabilities, and the app is not the db superuser
#   all    = static + clean-clone boot + conformance + fuzz + zap + load, all against the
#            committed HEAD exactly as a judge would clone and run it, then a second boot with
#            the graders' variables (GATE_GRADER_ENV) and the conformance and restart suites against it
#   graders = only that second boot (from a fresh clone of HEAD) and its two suites
#   load-local [base-url] = k6 scripts against a stack you already run, such as a
#            worktree's (default: $BASE_URL from scripts/wt-env.sh)
# Parallel-safe: from the main checkout it boots like a judge (project gateclone-<hash of the checkout path>, the spec's
# port, an empty environment). From a worktree the project, clone path and port come from the
# scripts/wt-env.sh offset, so lanes can run boot or all at once. GATE_PORT overrides the port.
# Needs only: bash, git, curl, docker. Config: gates/gates.env. Output: gates/out/.
set -o pipefail   # no -u: macOS bash 3.2 errors on empty arrays
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT"
[ -f gates/gates.env ] && . gates/gates.env
SPEC_PORT="${GATE_SPEC_PORT:-8000}"
if [ "$(git rev-parse --path-format=absolute --git-dir)" = "$(git rev-parse --path-format=absolute --git-common-dir)" ]; then
  MAIN_CHECKOUT=1; PROJECT="gateclone-$(git rev-parse --show-toplevel | cksum | cut -c1-6)"; PORT="${GATE_PORT:-$SPEC_PORT}"
else
  read -r WT_PROJECT WT_OFF < <(. scripts/wt-env.sh >/dev/null && echo "$COMPOSE_PROJECT_NAME $WT_OFFSET")
  MAIN_CHECKOUT=0; PROJECT="gate-${WT_PROJECT#wt-}-$WT_OFF"; PORT="${GATE_PORT:-$((18000 + WT_OFF))}"
fi
# Off the spec's port the compose file must publish the app as ${APP_PORT:-<spec port>}; boot passes only that.
BOOT_ENV=(); [ "$PORT" != "$SPEC_PORT" ] && BOOT_ENV=(APP_PORT="$PORT")
HEALTH_PATH="${GATE_HEALTH_PATH:-/health}"
OPENAPI="${GATE_OPENAPI:-/openapi.json}"      # URL path on the app, or a repo file path
WAIT="${GATE_WAIT_TIMEOUT:-300}"
FUZZ_EXAMPLES="${GATE_FUZZ_EXAMPLES:-50}"
OUT="$ROOT/gates/out"; mkdir -p "$OUT"; chmod 777 "$OUT" 2>/dev/null
CLONE="${TMPDIR:-/tmp}/$PROJECT-src"
# Gitignored (registry rules are not redistributable). Worktrees share the main checkout's cache.
RULES="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/gates/.cache/semgrep"
HOSTURL="http://localhost:$PORT"
CURL="http://host.docker.internal:$PORT"       # how tool containers reach the app
DRUN=(docker run --rm --add-host=host.docker.internal:host-gateway ${GATE_DOCKER_ARGS:-})
# Pinned tool images (pre-pull with: gates/gate.sh pull)
IMG_SEMGREP="${IMG_SEMGREP:-semgrep/semgrep:1.187.0}"
IMG_GITLEAKS="${IMG_GITLEAKS:-zricethezav/gitleaks:v8.30.1}"
IMG_TRIVY="${IMG_TRIVY:-aquasec/trivy:0.77.0}"
IMG_ST="${IMG_ST:-schemathesis/schemathesis:4.35.0}"
IMG_K6="${IMG_K6:-grafana/k6:2.4.0}"
IMG_ZAP="${IMG_ZAP:-zaproxy/zap-stable:latest}"
RESULTS=(); FAILED=0
note() { printf '\n== %s ==\n' "$*"; }
record() { # name exitcode [warn-codes...]
  local name="$1" rc="$2"; shift 2; local st="FAIL"
  [ "$rc" = 0 ] && st="PASS"
  for w in "$@"; do [ "$rc" = "$w" ] && st="WARN"; done
  [ "$st" = FAIL ] && FAILED=1
  RESULTS+=("$st  $name  (exit $rc, log gates/out/$name.log)")
  echo "-- $st $name (exit $rc)"
}
run() { # name cmd...   (tees a log, records result)
  local name="$1"; shift
  note "$name"
  "$@" 2>&1 | tee "$OUT/$name.log" | tail -n "${GATE_TAIL:-40}"
  return "${PIPESTATUS[0]}"
}
auth_header() { [ -x gates/auth.sh ] && gates/auth.sh "$HOSTURL" 2>/dev/null; }  # prints "Name: value"

g_pull() { # run once on good wifi: images, semgrep rule packs, trivy DB
  for i in $IMG_SEMGREP $IMG_GITLEAKS $IMG_TRIVY $IMG_ST $IMG_K6 $IMG_ZAP; do docker pull -q "$i"; done
  mkdir -p "$RULES"
  for p in default owasp-top-ten secrets; do
    curl -fsSL "https://semgrep.dev/c/p/$p" -o "$RULES/$p.yml" || echo "could not cache semgrep pack $p (will use the registry at scan time)"
  done
  "${DRUN[@]}" -v gate-trivy-cache:/root/.cache "$IMG_TRIVY" fs --download-db-only --quiet
}

# Gitleaks over the full history of the commit under test (HEAD of $1) and nothing else: worktrees share one git dir,
# so the default (every ref) would also scan other lanes' branches and stashes. -v puts each finding's file and line
# (redacted) in the log. Args: repo directory, result name.
g_gitleaks() {
  local dir="${1:-$ROOT}" name="${2:-gitleaks}" common
  common="$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir)"
  run "$name" "${DRUN[@]}" -v "$common:$common:ro" -v "$dir:/src" "$IMG_GITLEAKS" git /src --log-opts=HEAD --redact -v --no-banner
  local grc=$?
  if [ "$grc" = 0 ] && grep -qE '(^|[^0-9])0 commits scanned' "$OUT/$name.log"; then echo "gitleaks scanned 0 commits: the git history was not readable"; grc=1; fi
  record "$name" "$grc"
  return "$grc"
}

# Self-test of g_gitleaks: a throwaway repo whose HEAD history is clean and whose side branch holds a token must pass;
# the same token in HEAD's history must fail. The token is generated here, so nothing token-shaped is committed.
g_selftest() {
  local saved=("${RESULTS[@]}") savedf="$FAILED" t tok; t="$(mktemp -d "${TMPDIR:-/tmp}/gate-selftest.XXXXXX")" || { record selftest-gitleaks 1; return 1; }
  tok="ghp_$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 36)"
  ( cd "$t" && git init -q -b main . && git config user.email gate@example.com && git config user.name gate \
    && echo clean > README && git add README && git commit -qm clean \
    && git checkout -q -b side && printf 'token = "%s"\n' "$tok" > leak.txt && git add leak.txt && git commit -qm leak \
    && git checkout -q main ) || { rm -rf "$t"; record selftest-gitleaks 1; return 1; }
  local side=1 head=1
  g_gitleaks "$t" selftest-gitleaks-side-branch >/dev/null; side=$?
  ( cd "$t" && git merge -q --ff-only side ) || { rm -rf "$t"; record selftest-gitleaks 1; return 1; }
  g_gitleaks "$t" selftest-gitleaks-on-head >/dev/null; head=$?
  rm -rf "$t"
  local e empty=0; e="$(mktemp -d "${TMPDIR:-/tmp}/gate-selftest.XXXXXX")" && ( cd "$e" && git init -q -b main . ) \
    && { g_gitleaks "$e" selftest-gitleaks-no-commits >/dev/null; empty=$?; }
  rm -rf "$e"
  RESULTS=("${saved[@]}"); FAILED="$savedf"
  { note "selftest-gitleaks"
    echo "token only on a side branch: gitleaks exit $side (want 0)"
    echo "token in HEAD's history: gitleaks exit $head (want non-zero)"
    echo "no commits to scan: gitleaks exit $empty (want non-zero)"; } | tee "$OUT/selftest-gitleaks.log"
  [ "$side" = 0 ] && [ "$head" != 0 ] && [ "$empty" != 0 ]; record selftest-gitleaks $?
}

g_static() { # arg: directory to scan
  local dir="${1:-$ROOT}"
  # In a git worktree .git is a file pointing at the main repo's .git; mount that at the same path
  # or Gitleaks scans 0 commits and passes, and Semgrep cannot list tracked files.
  local common; common="$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir)"
  local gitmount=(-v "$common:$common:ro")
  # Rules: the local cache from `gate.sh pull` (gitignored, pinned, works offline), else the registry.
  local cfg=(--config p/default --config p/owasp-top-ten --config p/secrets)
  if ls "$RULES"/*.yml >/dev/null 2>&1; then
    cfg=(--config /rules)
  elif ! curl -fsS -m 10 -o /dev/null https://semgrep.dev/c/p/default; then
    echo "WARNING: no cached Semgrep rules in gates/.cache/semgrep and the registry is unreachable. Run gates/gate.sh pull on a good network."
    record semgrep 1; cfg=()
  fi
  if [ "${#cfg[@]}" -gt 0 ]; then
    run semgrep "${DRUN[@]}" "${gitmount[@]}" -v "$dir:/src" -v "$RULES:/rules:ro" -w /src "$IMG_SEMGREP" \
      semgrep scan "${cfg[@]}" --error --severity ERROR --severity WARNING --metrics off --disable-version-check \
      --exclude gates --exclude .claude --exclude transcripts .
    record semgrep $?
  fi
  g_gitleaks "$dir"
  run trivy "${DRUN[@]}" -v "$dir:/src" -v gate-trivy-cache:/root/.cache "$IMG_TRIVY" \
    fs --scanners vuln,misconfig --severity HIGH,CRITICAL --exit-code 1 --quiet \
    --skip-dirs gates/out /src
  record trivy $?
}

# The image the graders build: no HIGH or CRITICAL vulnerability in anything it ships (the base image's own
# npm included), and a non-root user. Arg: build context (default the working tree; `all` passes the clean clone).
g_image() {
  local ctx="${1:-$ROOT}" tag="$PROJECT-imagescan:latest" user
  note "image: build $ctx"
  if ! docker build -q -t "$tag" "$ctx" >"$OUT/image-build.log" 2>&1; then cat "$OUT/image-build.log"; record image-build 1; return; fi
  user="$(docker image inspect -f '{{.Config.User}}' "$tag")"
  case "$user" in ""|root|0|0:*|root:*) echo "the image runs as root (USER '$user')"; record image-user 1 ;; *) echo "image user: $user"; record image-user 0 ;; esac
  run image-trivy "${DRUN[@]}" -v /var/run/docker.sock:/var/run/docker.sock -v gate-trivy-cache:/root/.cache "$IMG_TRIVY" \
    image --scanners vuln --severity HIGH,CRITICAL --exit-code 1 --quiet "$tag"
  record image-trivy $?
  docker rmi "$tag" >/dev/null 2>&1
  # Every service built from this repo runs read-only, with no capabilities and no privilege gain.
  ( cd "$ctx" && env -i PATH="$PATH" HOME="$HOME" docker compose config --format json ) | python3 -I -c '
import json, sys
bad = []
cfg = json.load(sys.stdin)
for name, svc in cfg["services"].items():
    if "build" not in svc: continue
    if svc.get("read_only") is not True: bad.append(f"{name}: read_only is not true")
    if "ALL" not in (svc.get("cap_drop") or []): bad.append(f"{name}: cap_drop does not include ALL")
    if "no-new-privileges:true" not in (svc.get("security_opt") or []): bad.append(f"{name}: security_opt lacks no-new-privileges:true")
app_env = cfg["services"].get("app", {}).get("environment") or {}
db_env = cfg["services"].get("db", {}).get("environment") or {}
if app_env.get("DB_USER") in (None, db_env.get("POSTGRES_USER")): bad.append("app: connects as the database superuser (DB_USER equals POSTGRES_USER)")
print("\n".join(bad) or "built services are read-only, drop all capabilities and set no-new-privileges; the app is not the db superuser")
sys.exit(1 if bad else 0)' | tee "$OUT/image-hardening.log"
  record image-hardening "${PIPESTATUS[1]}"
}

# The graders run a bare `docker compose up`: no exported variables, no .env. Boot exactly like that.
bare() { env -i PATH="$PATH" HOME="$HOME" ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} "${BOOT_ENV[@]}" docker compose "$@"; }
# The graders then override some variables (GATE_GRADER_ENV in gates/gates.env): the same boot plus only those.
read -r -a GRADER_ENV <<< "${GATE_GRADER_ENV:-}"
graders() { env -i PATH="$PATH" HOME="$HOME" ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} "${BOOT_ENV[@]}" "${GRADER_ENV[@]}" docker compose "$@"; }

# Built images are tagged <project>-<service>; remove this gate project's, so no boot reuses a stale one.
g_rmi() {
  docker image ls --filter "reference=$PROJECT-*" --format '{{.Repository}}:{{.Tag}}' | sort -u | while read -r ref; do
    docker rmi "$ref" >/dev/null 2>&1 && echo "removed stale image $ref"
  done
}

g_clone() {
  docker compose -p "$PROJECT" --project-directory "$CLONE" down -v --remove-orphans >/dev/null 2>&1
  g_rmi
  rm -rf "$CLONE" && git clone -q --depth 1 "file://$ROOT" "$CLONE"
}

g_boot() {
  note "boot: clean clone of HEAD, empty environment"
  if [ -n "$(git status --porcelain)" ]; then
    echo "WARNING: uncommitted/untracked files are NOT in the clone (judges will not see them either):"
    git status --porcelain | head -20
  fi
  # free the spec's port: stop the main checkout's dev stack, if any (a worktree gates on its own port)
  [ "$MAIN_CHECKOUT" = 1 ] && [ "$PORT" = "$SPEC_PORT" ] && docker compose stop >/dev/null 2>&1
  g_clone || { record boot 1; return 1; }
  ( cd "$CLONE"
    [ -e .env ] && echo "note: a committed .env is part of the clone; the graders get it too"
    if ! bare config >/dev/null 2>"$OUT/boot.log"; then cat "$OUT/boot.log"; exit 10; fi
    bare config | grep -q 'healthcheck:' || { echo "No healthcheck in compose file: add one per service so --wait means something"; exit 11; }
    [ "${GATE_NO_CACHE:-0}" = 1 ] && bare -p "$PROJECT" build --no-cache --pull
    bare -p "$PROJECT" up -d --build --wait --wait-timeout "$WAIT" || exit 12
    curl -fsS --retry 10 --retry-delay 2 --retry-all-errors "$HOSTURL$HEALTH_PATH" >/dev/null || { echo "health check failed: $HOSTURL$HEALTH_PATH (off port $SPEC_PORT the compose file must publish \${APP_PORT:-$SPEC_PORT})"; exit 13; }
    # second start on existing volumes: migrations/seed must be idempotent
    bare -p "$PROJECT" down || exit 14
    bare -p "$PROJECT" up -d --wait --wait-timeout "$WAIT" || exit 15
    curl -fsS --retry 10 --retry-delay 2 --retry-all-errors "$HOSTURL$HEALTH_PATH" >/dev/null || exit 16
  ) 2>&1 | tee -a "$OUT/boot.log" | tail -n 25
  local rc="${PIPESTATUS[0]}"
  [ "$rc" != 0 ] && docker compose -p "$PROJECT" --project-directory "$CLONE" logs --tail 60 2>&1 | tee -a "$OUT/boot.log" | tail -n 60
  record boot "$rc"; return "$rc"
}
# Conformance (and holdout, when present) against the bare boot: proves the app works with zero setup.
# The suites get only the base URL (CONFORMANCE_BASE_URL and BASE_URL); any token they need must be the committed default the app also uses.
g_suites() {
  local cmd="${GATE_CONFORMANCE_CMD:-npm run test:conformance}"
  run conformance env -i PATH="$PATH" HOME="$HOME" BASE_URL="$HOSTURL" CONFORMANCE_BASE_URL="$HOSTURL" bash -c "cd '$ROOT' && mkdir -p test-results && $cmd"
  record conformance $?
  if [ -n "${GATE_HOLDOUT_CMD:-}" ]; then
    run holdout env -i PATH="$PATH" HOME="$HOME" BASE_URL="$HOSTURL" CONFORMANCE_BASE_URL="$HOSTURL" bash -c "cd '$ROOT' && $GATE_HOLDOUT_CMD"
    record holdout $?
  fi
  if [ -n "${GATE_ABUSE_CMD:-}" ]; then
    run abuse env -i PATH="$PATH" HOME="$HOME" BASE_URL="$HOSTURL" CONFORMANCE_BASE_URL="$HOSTURL" bash -c "cd '$ROOT' && $GATE_ABUSE_CMD"
    record abuse $?
  fi
}

# Second boot of the same clone, project and port on fresh volumes, with GATE_GRADER_ENV added the way the
# graders override variables, so tests that skip on the defaults (webhook delivery to a receiver on the host,
# order expiry, waitlist promotion, retries) run. The suites get the same variables, so they know the hold,
# the retry base and the allowed receiver host. Then the restart tests, alone, against that boot.
g_graders() {
  note "graders boot: $(printf '%s ' "${GRADER_ENV[@]}")"
  [ "${#GRADER_ENV[@]}" -gt 0 ] || { echo "GATE_GRADER_ENV is empty in gates/gates.env"; record graders-boot 1; return 1; }
  ( cd "$CLONE"
    graders -p "$PROJECT" down -v --remove-orphans || exit 20
    graders -p "$PROJECT" up -d --build --wait --wait-timeout "$WAIT" || exit 21
    curl -fsS --retry 10 --retry-delay 2 --retry-all-errors "$HOSTURL$HEALTH_PATH" >/dev/null || { echo "health check failed: $HOSTURL$HEALTH_PATH"; exit 22; }
    cid="$(graders -p "$PROJECT" ps -q app)"; [ -n "$cid" ] || { echo "no running app service in project $PROJECT"; exit 23; }
    envs="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$cid")" || exit 23
    miss=0
    for kv in "${GRADER_ENV[@]}"; do
      printf '%s\n' "$envs" | grep -qxF "$kv" || { echo "the app container did not get $kv: the compose file must read \${${kv%%=*}:-default}"; miss=1; }
    done
    [ "$miss" = 0 ] || exit 24
    echo "app container has $(printf '%s ' "${GRADER_ENV[@]}")"
  ) 2>&1 | tee "$OUT/graders-boot.log" | tail -n 25
  local rc="${PIPESTATUS[0]}"
  [ "$rc" != 0 ] && docker compose -p "$PROJECT" --project-directory "$CLONE" logs --tail 60 2>&1 | tee -a "$OUT/graders-boot.log" | tail -n 60
  record graders-boot "$rc"
  [ "$rc" = 0 ] || return "$rc"
  local cmd="${GATE_CONFORMANCE_CMD:-npm run test:conformance}" suite_env
  suite_env=(PATH="$PATH" HOME="$HOME" ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} BASE_URL="$HOSTURL" CONFORMANCE_BASE_URL="$HOSTURL" "${GRADER_ENV[@]}")
  run conformance-graders env -i "${suite_env[@]}" bash -c "cd '$ROOT' && mkdir -p test-results && $cmd"
  record conformance-graders $?
  local restart="${GATE_RESTART_TEST:-tests/conformance/expiry/restart.test.ts}"
  if [ -f "$restart" ]; then
    run conformance-restart env -i "${suite_env[@]}" CONFORMANCE_RESTART=1 bash -c "cd '$ROOT' && node --test --test-concurrency=1 '$restart'"
    record conformance-restart $?
  else
    note conformance-restart; echo "no $restart: nothing to run"; record conformance-restart 0
  fi
}
g_down() { docker compose -p "$PROJECT" --project-directory "$CLONE" down -v --remove-orphans >/dev/null 2>&1; }

# Schemathesis. A second pass runs as admin when GATE_FUZZ_ADMIN_HEADER ("Name: value") is set;
# the two passes share the GATE_FUZZ_SECONDS budget. GATE_FUZZ_EXCLUDE_CHECKS needs GATE_FUZZ_EXCLUDE_REASON,
# or the fuzz gate fails. gates/schemathesis.toml, when present, is passed with --config-file and
# replaces --checks all, which would otherwise re-enable the checks it disables.
# Advisory: a 5xx, a crash or a schema that will not load fails the gate; any other finding is WARN
# (exit 2) unless it is listed in gates/fuzz-known-fp.txt with a reason. GATE_FUZZ_STRICT=1 restores fail-on-any.
g_fuzz() {
  local schema mount=() ex=() cfg=(--checks all) secs="${GATE_FUZZ_SECONDS:-180}"
  [ -n "${GATE_FUZZ_ADMIN_HEADER:-}" ] && secs=$(( secs / 2 ))
  if [ -f gates/schemathesis.toml ]; then
    mount+=(-v "$ROOT/gates/schemathesis.toml:/cfg/schemathesis.toml:ro"); cfg=()
  fi
  case "$OPENAPI" in
    /*) schema="$CURL$OPENAPI" ;;
    *)  schema="/schema/$(basename "$OPENAPI")"; mount=(-v "$ROOT/$(dirname "$OPENAPI"):/schema:ro") ;;
  esac
  if [ -n "${GATE_FUZZ_EXCLUDE_CHECKS:-}" ]; then
    if [ -z "${GATE_FUZZ_EXCLUDE_REASON:-}" ]; then
      echo "GATE_FUZZ_EXCLUDE_CHECKS is set without GATE_FUZZ_EXCLUDE_REASON in gates/gates.env"; record fuzz 1; return
    fi
    echo "fuzz: excluding checks $GATE_FUZZ_EXCLUDE_CHECKS because: $GATE_FUZZ_EXCLUDE_REASON"
    ex=(--exclude-checks "$GATE_FUZZ_EXCLUDE_CHECKS")
  fi
  fuzz_pass() { # name header
    local h=(); [ -n "$2" ] && h=(-H "$2")
    local top=(); [ -f gates/schemathesis.toml ] && top=(--config-file /cfg/schemathesis.toml)
    run "$1" "${DRUN[@]}" "${mount[@]}" -v "$OUT:/out" "$IMG_ST" "${top[@]}" run "$schema" --url "$CURL" \
      "${h[@]}" "${cfg[@]}" "${ex[@]}" --max-examples "$FUZZ_EXAMPLES" -w "${GATE_FUZZ_WORKERS:-1}" \
      --max-time "$secs" --continue-on-failure --report junit \
      --report-junit-path "/out/$1-junit.xml" --no-color
    note "$1 triage"
    python3 gates/fuzz_triage.py "$OUT/$1-junit.xml" gates/fuzz-known-fp.txt "${GATE_FUZZ_STRICT:-0}" | tee -a "$OUT/$1.log"
    record "$1" "${PIPESTATUS[0]}" 2
  }
  fuzz_pass fuzz "$(auth_header)"
  [ -n "${GATE_FUZZ_ADMIN_HEADER:-}" ] && fuzz_pass fuzz-admin "$GATE_FUZZ_ADMIN_HEADER"
}

g_zap() {
  local a z=(); a="$(auth_header)"
  [ -n "$a" ] && z=(-e "ZAP_AUTH_HEADER=${a%%:*}" -e "ZAP_AUTH_HEADER_VALUE=${a#*: }")
  case "$OPENAPI" in
    /*) run zap "${DRUN[@]}" "${z[@]}" -v "$OUT:/zap/wrk:rw" "$IMG_ZAP" zap-api-scan.py -t "$CURL$OPENAPI" -f openapi -O "$CURL" -r zap.html -s ;;
    *)  run zap "${DRUN[@]}" "${z[@]}" -v "$OUT:/zap/wrk:rw" "$IMG_ZAP" zap-baseline.py -t "$CURL" -r zap.html -s ;;
  esac
  record zap $? 2     # exit 2 = warnings only: read them, do not block on them
}

g_load() {
  local f rc any=0 a v kenv=(); a="$(auth_header)"
  for v in ${GATE_ENV_PASS:-}; do kenv+=(-e "$v=${!v}"); done   # e.g. ADMIN_TOKEN, read as __ENV.ADMIN_TOKEN
  for f in gates/load/*.js; do
    [ -e "$f" ] || continue; any=1
    local n; n="load-$(basename "$f" .js)"
    run "$n" "${DRUN[@]}" -v "$ROOT/gates/load:/scripts:ro" -e BASE_URL="$CURL" -e AUTH_HEADER="$a" "${kenv[@]}" \
      "$IMG_K6" run --quiet --no-usage-report "/scripts/$(basename "$f")"
    record "$n" $?
  done
  if [ "$any" = 0 ]; then
    # Templates are *.js.example. Before the spec exists that is expected; after it, a gap.
    if [ -f docs/spec/SPEC.md ]; then echo "no gates/load/*.js scripts: copy gates/load/*.js.example for this spec"; record load 1
    else echo "no load scripts yet (no spec)"; record load 2 2; fi
  fi
}

summary() {
  { echo "# Gate summary $(date -u +%FT%TZ) commit $(git rev-parse --short HEAD)"; printf '%s\n' "${RESULTS[@]}"; } | tee "$OUT/summary.txt"
  exit "$FAILED"
}

case "${1:-all}" in
  pull)   g_pull ;;
  selftest) g_selftest; summary ;;
  fast|static) g_static "$ROOT"; summary ;;
  image)  g_image "$ROOT"; summary ;;
  boot)   g_boot; g_down; summary ;;
  suites) g_boot && { g_suites; g_graders; }; g_down; summary ;;
  graders) if g_clone; then g_graders; else record graders-boot 1; fi; g_down; summary ;;
  fuzz|zap|load) # against an already-running stack on $PORT
          "g_$1"; summary ;;
  load-local) # k6 against your own running stack, e.g. a worktree's after `source scripts/wt-env.sh`
          u="${2:-${BASE_URL:-}}"
          [ -n "$u" ] || { echo "usage: $0 load-local <base-url> (or export BASE_URL)"; exit 2; }
          HOSTURL="$u"; CURL="$(printf '%s' "$u" | sed -E 's#://(localhost|127\.0\.0\.1)#://host.docker.internal#')"
          g_load; summary ;;
  all)    g_selftest; g_static "$ROOT"
          if g_boot; then g_image "$CLONE"; g_suites; g_fuzz; g_load; [ "${GATE_ZAP:-1}" = 1 ] && g_zap; g_graders; fi
          g_down; summary ;;
  *) echo "usage: $0 [pull|selftest|fast|image|boot|suites|graders|fuzz|zap|load|load-local [base-url]|all]"; exit 2 ;;
esac
