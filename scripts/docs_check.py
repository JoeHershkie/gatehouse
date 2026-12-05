#!/usr/bin/env python3
"""Docs gate. Reports each place a doc makes a claim the repo does not back:
a dead relative link, a path in backticks that does not exist, an ADR missing
from the index, a required doc or section missing, or leftover TODO markers.
Outside audit reports in docs/audit/ are quoted as written (they name paths in
the auditor's own clone) and are not checked.
By default it only warns, so lanes can land while the docs grow.
DOCS_STRICT=1 makes every finding fail (make freeze sets it).
Run before commit: python3 scripts/docs_check.py"""
import os, re, sys
from pathlib import Path

REQUIRED = {
    "README.md": ["## Run it", "## Architecture", "## Testing", "## Known limitations", "## Security", "## How this was built"],
    "HARNESS.md": ["## Agent setup", "## Where the harness files live"],
    "DECISIONS.md": [],
    "docs/ARCHITECTURE.md": ["```mermaid", "## Components", "## Data model", "## Request flow", "## Trade-offs"],
    "docs/SECURITY.md": ["## Threat model", "## Controls"],
    "docs/LOAD.md": ["## Method", "## Results"],
    "docs/SPEC-CHANGES.md": [],
    "docs/adr/README.md": [],
}
errors = []
docs = [Path("README.md")] + sorted(d for d in Path("docs").rglob("*.md") if d.parts[:2] != ("docs", "audit"))
for name, sections in REQUIRED.items():
    p = Path(name)
    if not p.is_file():
        errors.append(f"{name}: missing. Run the docs-pass skill.")
        continue
    text = p.read_text()
    errors += [f"{name}: missing section '{s}'." for s in sections if s not in text]
for p in docs:
    if not p.is_file():
        continue
    text = p.read_text()
    prose = re.sub(r"```.*?```", "", text, flags=re.S)
    for m in re.finditer(r"\[[^\]]*\]\(([^)#\s]+)(?:#[^)]*)?\)", prose):
        target = m.group(1)
        if not re.match(r"[a-z]+:", target) and not (p.parent / target).exists():
            errors.append(f"{p}: dead link {target}. Fix the path or remove the link.")
    for m in re.finditer(r"`((?:src|app|tests?|scripts|docs|\.claude)/[\w./\-]+)`", prose):
        if not Path(m.group(1)).exists():
            errors.append(f"{p}: names {m.group(1)}, which does not exist. Update the doc to match the code.")
    if re.search(r"\bTODO\b|\bTBD\b|<fill", text):
        errors.append(f"{p}: has a TODO/TBD placeholder. Fill it in or delete the line.")
index = Path("docs/adr/README.md").read_text() if Path("docs/adr/README.md").is_file() else ""
for adr in sorted(Path("docs/adr").glob("[0-9]*.md")):
    if adr.name.startswith("0000"):
        continue
    if adr.name not in index:
        errors.append(f"docs/adr/README.md: does not list {adr.name}. Add a row.")
    if "## Status" not in adr.read_text():
        errors.append(f"{adr}: no '## Status' section.")
strict = os.environ.get("DOCS_STRICT") == "1"
if not errors:
    print("docs ok")
    sys.exit(0)
print("\n".join(("docs: FAIL " if strict else "docs: WARN ") + e for e in errors))
if not strict:
    print(f"docs: {len(errors)} warnings. They fail the freeze (DOCS_STRICT=1, make freeze).")
sys.exit(1 if strict else 0)
