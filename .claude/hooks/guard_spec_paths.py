#!/usr/bin/env python3
"""Claude Code PreToolUse hook for Edit|Write|MultiEdit|NotebookEdit.

Builders may not change the spec, the clause ledger or the conformance tests.
Only a session started with SPEC_ROLE=testwriter (or SPEC_ROLE=intake for docs/spec) may.
Exit 2 blocks the call and shows the message to the agent.
"""
import json, os, sys

RULES = {"tests/conformance/": {"testwriter"}, "docs/spec/": {"intake", "testwriter"}}

data = json.load(sys.stdin)
path = (data.get("tool_input") or {}).get("file_path") or (data.get("tool_input") or {}).get("notebook_path") or ""
root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
rel = os.path.relpath(os.path.abspath(os.path.join(root, path)), root).replace(os.sep, "/") + ("/" if path.endswith("/") else "")
role = os.environ.get("SPEC_ROLE", "")
for prefix, roles in RULES.items():
    if rel.startswith(prefix) and role not in roles:
        sys.stderr.write(
            f"Blocked: {rel} is held by the spec ledger. A failing conformance test means the app is wrong. "
            "Fix the app. If the test contradicts docs/spec/SPEC.md, write the clause id and the quote to "
            "docs/spec-disputes/<lane>.md and carry on with other work.\n"
        )
        sys.exit(2)
sys.exit(0)
