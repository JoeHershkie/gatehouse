#!/usr/bin/env bash
# Prints one "Authorization: Bearer <token>" line for the fuzz, ZAP and load gates.
# $1 is the base URL (http://localhost:PORT). Registers a throwaway user with a random email and
# password on every call, so no credential is committed and reruns never collide.
set -euo pipefail
BASE="${1:?usage: gates/auth.sh <base-url>}"
rand="$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 20)"
body="$(printf '{"email":"gate-%s@example.com","password":"gate-%s-Pw","name":"Gate fuzz"}' "$rand" "$rand")"
resp="$(curl -fsS -m 30 -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' --data-binary "$body")"
token="$(printf '%s' "$resp" | sed -nE 's/.*"token"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p')"
[ -n "$token" ] || { echo "gates/auth.sh: no token in the register reply" >&2; exit 1; }
printf 'Authorization: Bearer %s\n' "$token"
