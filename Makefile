# Fast gate used by scripts/land.sh: lint, type check, unit tests, then database tests against a throwaway
# migrated Postgres (scripts/with-db.sh). Slow suites (conformance, load, scans) run with gates/gate.sh all.
STACK_VERIFY ?= npm run -s verify:fast && WITH_DB_MIGRATE="npm run -s migrate" scripts/with-db.sh npm run -s test:db
# A worktree's ports and base URLs from scripts/wt-env.sh, so make targets keep them in a new shell.
-include .wt-env

.PHONY: verify trace traceability docs gates freeze compose-env dev logs down conformance conformance-fast
verify: trace docs compose-env
	$(STACK_VERIFY)
	gates/gate.sh fast
trace:
	@if [ ! -f docs/spec/SPEC.md ]; then echo "WARNING: no spec yet (docs/spec/SPEC.md missing): ledger checks skipped"; else \
	  python3 scripts/quote_check.py && python3 scripts/trace_check.py; fi
traceability:
	python3 scripts/trace_check.py --write docs/TRACEABILITY.md
docs:
	python3 scripts/docs_check.py
# The graders override these, so the compose file must read each one as ${VAR:-default}.
COMPOSE_FILE_CHECKED ?= docker-compose.yml
compose-env:
	@if [ -f $(COMPOSE_FILE_CHECKED) ]; then for v in ORDER_HOLD_SECONDS WEBHOOK_RETRY_BASE_SECONDS WEBHOOK_ALLOWED_HOSTS; do \
	  grep -qF "\$${$$v:-" $(COMPOSE_FILE_CHECKED) || { echo "$(COMPOSE_FILE_CHECKED) must read $$v as \$${$$v:-default}"; exit 1; }; done; fi
gates:
	gates/gate.sh all
# Before the freeze: docs findings fail here instead of warning, then every gate with no Docker build cache.
freeze:
	DOCS_STRICT=1 python3 scripts/docs_check.py
	GATE_NO_CACHE=1 gates/gate.sh all
# This worktree's own stack, on the ports scripts/wt-env.sh gives it. dev refuses a second start.
dev:
	@. scripts/wt-env.sh >/dev/null; if [ -n "$$(docker compose ps -q app 2>/dev/null)" ]; then \
	  echo "stack $$COMPOSE_PROJECT_NAME is already running on $$BASE_URL (make down first)"; exit 1; fi; \
	  docker compose up -d --build --wait db app && echo "up: $$BASE_URL"
logs:
	@. scripts/wt-env.sh >/dev/null; docker compose logs --tail 200 --no-color
down:
	@. scripts/wt-env.sh >/dev/null; docker compose down -v
conformance:
	@. scripts/wt-env.sh >/dev/null; npm run -s test:conformance
conformance-fast:
	@. scripts/wt-env.sh >/dev/null; npm run -s test:conformance:fast
