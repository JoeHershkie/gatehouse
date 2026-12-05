#!/usr/bin/env bash
set -euo pipefail

SUITE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

_orig_BASE_URL="${BASE_URL-__UNSET__}"
_orig_CONFORMANCE_BASE_URL="${CONFORMANCE_BASE_URL-__UNSET__}"
_orig_ORDER_HOLD_SECONDS="${ORDER_HOLD_SECONDS-__UNSET__}"
_orig_WEBHOOK_RETRY_BASE_SECONDS="${WEBHOOK_RETRY_BASE_SECONDS-__UNSET__}"
_orig_WEBHOOK_ALLOWED_HOSTS="${WEBHOOK_ALLOWED_HOSTS-__UNSET__}"
_orig_WEBHOOK_RECEIVER_HOST="${WEBHOOK_RECEIVER_HOST-__UNSET__}"

if [[ -f "$SUITE_DIR/.target_env" ]]; then
  # shellcheck disable=SC1091
  source "$SUITE_DIR/.target_env"
elif [[ -f "$SUITE_DIR/../.target_env" ]]; then
  # shellcheck disable=SC1091
  source "$SUITE_DIR/../.target_env"
fi

[[ "$_orig_BASE_URL" != "__UNSET__" ]] && export BASE_URL="$_orig_BASE_URL"
[[ "$_orig_CONFORMANCE_BASE_URL" != "__UNSET__" ]] && export CONFORMANCE_BASE_URL="$_orig_CONFORMANCE_BASE_URL"
[[ "$_orig_ORDER_HOLD_SECONDS" != "__UNSET__" ]] && export ORDER_HOLD_SECONDS="$_orig_ORDER_HOLD_SECONDS"
[[ "$_orig_WEBHOOK_RETRY_BASE_SECONDS" != "__UNSET__" ]] && export WEBHOOK_RETRY_BASE_SECONDS="$_orig_WEBHOOK_RETRY_BASE_SECONDS"
[[ "$_orig_WEBHOOK_ALLOWED_HOSTS" != "__UNSET__" ]] && export WEBHOOK_ALLOWED_HOSTS="$_orig_WEBHOOK_ALLOWED_HOSTS"
[[ "$_orig_WEBHOOK_RECEIVER_HOST" != "__UNSET__" ]] && export WEBHOOK_RECEIVER_HOST="$_orig_WEBHOOK_RECEIVER_HOST"

if [[ -z "${BASE_URL:-}" ]]; then
  if [[ -n "${CONFORMANCE_BASE_URL:-}" ]]; then
    export BASE_URL="$CONFORMANCE_BASE_URL"
  elif [[ -f "$SUITE_DIR/../.base_url" ]]; then
    export BASE_URL="$(tr -d '[:space:]' < "$SUITE_DIR/../.base_url")"
  else
    export BASE_URL="http://localhost:8080"
  fi
fi

OUT_PATH="$PWD/docs/audit/holdout.md"
node "$SUITE_DIR/lib/run-suite.mjs" "$OUT_PATH"
exit 0
