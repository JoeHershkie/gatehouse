# Fast gate used by scripts/land.sh. Fill STACK_VERIFY at kickoff once the stack is chosen
# (lint, type check, fast tests). Slow suites run with gates/gate.sh all.
STACK_VERIFY ?= true
# A worktree's ports and base URLs from scripts/wt-env.sh, so make targets keep them in a new shell.
-include .wt-env

.PHONY: verify trace traceability docs gates freeze compose-env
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
