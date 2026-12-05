#!/usr/bin/env python3
"""Ownership gate for scripts/land.sh. Standard library only.

Usage: owns_check.py <lane> <base-ref>
A branch named lane-<lane> may only change paths that match the backticked globs on the
"Owns:" line of tasks/<lane>.md (a glob ending in / covers everything under it), plus tasks/<lane>.needs.md, tasks/<lane>.done.md, its decision
records docs/adr/NNNN-<lane>-*.md, its disputes file docs/spec-disputes/<lane>.md and transcripts/.
Only a test-writer lane (name contains testwriter) may change tests/conformance/; only a test-writer or intake lane may change docs/spec/.
A branch with no tasks/<lane>.md is the lead's and is not restricted here.
"""
import re, subprocess, sys
from pathlib import Path

lane, base = sys.argv[1], sys.argv[2]
task = Path(f"tasks/{lane}.md")
changed = subprocess.run(["git", "diff", "--name-only", f"{base}...HEAD"], capture_output=True, text=True, check=True).stdout.split()


def to_regex(glob):
    if glob.endswith("/"):
        glob += "**"
    out, i = "", 0
    while i < len(glob):
        if glob.startswith("**", i):
            out += ".*"; i += 2
        elif glob[i] == "*":
            out += "[^/]*"; i += 1
        else:
            out += re.escape(glob[i]); i += 1
    return re.compile(out + "$")


errors = []
for path in changed:
    if path.startswith("tests/conformance/") and "testwriter" not in lane:
        errors.append(f"{path}: only the testwriter lane changes conformance tests")
    if path.startswith("docs/spec/") and not ("testwriter" in lane or "intake" in lane):
        errors.append(f"{path}: only intake or the testwriter changes docs/spec/")
if task.is_file():
    owns = next((l for l in task.read_text().splitlines() if l.lstrip("- ").startswith("Owns:")), "")
    always = [f"tasks/{lane}.needs.md", f"tasks/{lane}.done.md", f"docs/adr/*-{lane}-*.md", f"docs/spec-disputes/{lane}.md", "transcripts/**"]
    globs = re.findall(r"`([^`]+)`", owns) + always
    pats = [to_regex(g) for g in globs]
    for path in changed:
        if not any(p.match(path) for p in pats):
            errors.append(f"{path}: not in this lane's Owns ({', '.join(globs[:-len(always)])}). Ask the lead in tasks/{lane}.needs.md")
for e in sorted(set(errors)):
    print("land: OWNERSHIP " + e, file=sys.stderr)
sys.exit(1 if errors else 0)
