#!/usr/bin/env bash
# with-db.sh: run a command against a throwaway, migrated Postgres, for database tests in `make verify`.
#   scripts/with-db.sh npm run test:db
# Starts one container on a random loopback port (never 5432), exports DATABASE_URL, runs
# WITH_DB_MIGRATE (the stack's migration command, e.g. "npm run migrate"), runs the command,
# and removes the container on exit. Safe to run in several worktrees at once.
# Env: WITH_DB_IMAGE (default postgres:18), WITH_DB_NAME (default app), WITH_DB_MIGRATE (default none).
set -euo pipefail
[ "$#" -gt 0 ] || { echo "usage: scripts/with-db.sh <command> [args...]" >&2; exit 2; }
cd "$(git rev-parse --show-toplevel)"
db="${WITH_DB_NAME:-app}"
name="verify-db-$(basename "$PWD" | tr -c 'a-zA-Z0-9\n' '-')-$$"
password="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
cleanup() { docker rm -f -v "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run -d --name "$name" -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER=app -e POSTGRES_DB="$db" -e POSTGRES_PASSWORD="$password" \
  "${WITH_DB_IMAGE:-postgres:18}" -c fsync=off -c max_connections=200 >/dev/null
port=""
for _ in $(seq 1 60); do
  port="$(docker port "$name" 5432/tcp 2>/dev/null | head -n 1 | sed 's/.*://')"
  if [ -n "$port" ] && docker exec "$name" pg_isready -q -h 127.0.0.1 -U app -d "$db"; then break; fi
  sleep 0.5
done
docker exec "$name" pg_isready -q -h 127.0.0.1 -U app -d "$db" || { echo "with-db: postgres did not start" >&2; docker logs "$name" >&2; exit 1; }
export DATABASE_URL="postgres://app:${password}@127.0.0.1:${port}/${db}"
[ -n "${WITH_DB_MIGRATE:-}" ] && bash -c "$WITH_DB_MIGRATE"
"$@"
