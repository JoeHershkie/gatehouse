#!/usr/bin/env python3
"""Claude Code PreToolUse hook for Edit|Write|MultiEdit|NotebookEdit.

Builders may not change the spec, the clause ledger or the conformance tests.
Only a session started with SPEC_ROLE=testwriter (or SPEC_ROLE=intake for docs/spec) may,
and docs/spec/ may also be written in a checkout on the lead branch (intake), since sessions
started over Remote Control or from the desktop app do not get SPEC_ROLE.
Paths are resolved against the git checkout that holds the file, so a session cannot reach
another worktree's docs/spec/ or tests/conformance/ around the guard.
Exit 2 blocks the call and shows the message to the agent.
"""
import json, os, subprocess, sys

RULES = {"tests/conformance/": {"testwriter"}, "docs/spec/": {"intake", "testwriter"}}
BRANCH_RULES = {"docs/spec/": {"lead"}}


def git(d, *args):
    try:
        r = subprocess.run(["git", "-C", d, *args], capture_output=True, text=True, timeout=5)
        return r.stdout.strip() if r.returncode == 0 else ""
    except Exception:
        return ""


data = json.load(sys.stdin)
tool_input = data.get("tool_input") or {}
path = tool_input.get("file_path") or tool_input.get("notebook_path") or ""
root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
target = os.path.abspath(os.path.join(root, path))
d = os.path.dirname(target)
while not os.path.isdir(d) and os.path.dirname(d) != d:
    d = os.path.dirname(d)
top = git(d, "rev-parse", "--show-toplevel")
branch = git(d, "rev-parse", "--abbrev-ref", "HEAD") if top else ""
rel = os.path.relpath(os.path.realpath(target), os.path.realpath(top or root)).replace(os.sep, "/") + ("/" if path.endswith("/") else "")
role = os.environ.get("SPEC_ROLE", "")
for prefix, roles in RULES.items():
    if not rel.startswith(prefix) or role in roles or branch in BRANCH_RULES.get(prefix, set()):
        continue
    sys.stderr.write(
        f"Blocked: {rel} is held by the spec ledger. A failing conformance test means the app is wrong. "
        "Fix the app. If the test contradicts docs/spec/SPEC.md, write the clause id and the quote to "
        "docs/spec-disputes/<lane>.md and carry on with other work.\n"
    )
    sys.exit(2)
sys.exit(0)
