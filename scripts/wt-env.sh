#!/usr/bin/env bash
# wt-env.sh: source this in a worktree before `docker compose up`, so parallel stacks do not collide.
#   source scripts/wt-env.sh && docker compose up -d --wait db app   (long-running services only;
#   a one-shot job runs with docker compose run --rm --build <job>)
# It gives every worktree its own compose project name and a free host port for the app, probed once
# and kept in the worktree's git dir (wt-port), so the port stays the same and no two worktrees claim one.
# The compose file publishes the app as ${APP_PORT:-<the spec's port>}, so a plain `docker compose up`
# with no env (what the judges run) uses the spec's port. It publishes no database port.
# If docker-compose.dev.yml exists, it is layered on (COMPOSE_FILE) and may publish the database on
# 127.0.0.1:${DB_PORT} only; DB_PORT is exported only then.
# gates/gate.sh reads WT_OFFSET to give a worktree's gate run its own project and port (exported as GATE_PORT).
# Everything is also written to .wt-env (gitignored), which the Makefile includes, so a new shell keeps it.
_root="$(git rev-parse --show-toplevel)"
_name="$(basename "$_root" | tr -c 'a-zA-Z0-9\n' '-' | tr 'A-Z' 'a-z')"
_off=$(( $(printf '%s' "$_root" | cksum | cut -d' ' -f1) % 400 + 1 ))
_claim="$(git rev-parse --path-format=absolute --git-dir)/wt-port"
_wt_free() { # first port from $1 that no worktree claims and nothing listens on
  _p="$1"; _n=0
  _taken="$(find "$(git rev-parse --path-format=absolute --git-common-dir)" -maxdepth 3 -name wt-port -exec cat {} + 2>/dev/null)"
  while [ "$_n" -lt 400 ]; do
    if ! printf '%s\n' "$_taken" | tr ' ' '\n' | grep -qx "$_p" && ! nc -z 127.0.0.1 "$_p" >/dev/null 2>&1; then break; fi
    _p=$(( _p + 1 )); _n=$(( _n + 1 ))
  done
  echo "$_p"
}
_dev=""; [ -f "$_root/docker-compose.dev.yml" ] && _dev=1
if [ -s "$_claim" ]; then
  read -r _app _db < "$_claim"
else
  _app="$(_wt_free $(( 8080 + _off )))"; _db=""
  [ -n "$_dev" ] && _db="$(_wt_free $(( 15432 + _off )))"
  echo "$_app $_db" > "$_claim"
fi
if [ -n "$_dev" ] && [ -z "$_db" ]; then _db="$(_wt_free $(( 15432 + _off )))"; echo "$_app $_db" > "$_claim"; fi
export WT_OFFSET="$_off"
export COMPOSE_PROJECT_NAME="wt-${_name}"
export APP_PORT="$_app"
export BASE_URL="http://localhost:${APP_PORT}"
export CONFORMANCE_BASE_URL="$BASE_URL"
unset DB_PORT COMPOSE_FILE GATE_PORT
if [ "$(git rev-parse --path-format=absolute --git-dir)" != "$(git rev-parse --path-format=absolute --git-common-dir)" ]; then
  export GATE_PORT=$(( 18000 + _off ))
fi
if [ -n "$_dev" ]; then
  _base=docker-compose.yml
  for _f in compose.yaml compose.yml docker-compose.yaml; do [ -f "$_root/$_f" ] && _base="$_f"; done
  export COMPOSE_FILE="$_base:docker-compose.dev.yml"
  export DB_PORT="$_db"
fi
{ for _v in WT_OFFSET COMPOSE_PROJECT_NAME APP_PORT BASE_URL CONFORMANCE_BASE_URL GATE_PORT COMPOSE_FILE DB_PORT; do
    eval "_val=\${$_v:-}"; [ -n "$_val" ] && echo "export $_v=$_val"
  done; } > "$_root/.wt-env"
echo "wt-env: project=$COMPOSE_PROJECT_NAME app=$APP_PORT${DB_PORT:+ db=127.0.0.1:$DB_PORT (docker-compose.dev.yml)}"
unset _root _name _off _claim _dev _app _db _p _n _taken _base _f _v _val
unset -f _wt_free
