# Fast gate used by scripts/land.sh. Fill STACK_VERIFY at kickoff once the stack is chosen
# (lint, type check, fast tests). Slow suites run with gates/gate.sh all.
STACK_VERIFY ?= true
# A worktree's ports and base URLs from scripts/wt-env.sh, so make targets keep them in a new shell.
-include .wt-env

.PHONY: verify trace traceability docs gates freeze
verify: trace docs
	$(STACK_VERIFY)
	gates/gate.sh fast
trace:
	@if [ ! -f docs/spec/SPEC.md ]; then echo "WARNING: no spec yet (docs/spec/SPEC.md missing): ledger checks skipped"; else \
	  python3 scripts/quote_check.py && python3 scripts/trace_check.py; fi
traceability:
	python3 scripts/trace_check.py --write docs/TRACEABILITY.md
docs:
	python3 scripts/docs_check.py
gates:
	gates/gate.sh all
# Before the freeze: docs findings fail here instead of warning, then every gate with no Docker build cache.
freeze:
	DOCS_STRICT=1 python3 scripts/docs_check.py
	GATE_NO_CACHE=1 gates/gate.sh all
