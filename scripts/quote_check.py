#!/usr/bin/env python3
"""Verbatim check for the clause ledger. Standard library only. Run by `make trace`.

Usage: quote_check.py [--clauses docs/spec/clauses.json] [--spec docs/spec/SPEC.md]
Fails (exit 1) when a clause's text is not a verbatim substring of SPEC.md (runs of whitespace
count as one space), or when two clauses share the same text and section without distinct
"aspect" values (a sentence split into several testable things names each part in "aspect").
"""
import argparse, json, os, re, sys


def norm(s):
    return re.sub(r"\s+", " ", s).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--clauses", default="docs/spec/clauses.json")
    ap.add_argument("--spec", default="docs/spec/SPEC.md")
    a = ap.parse_args()
    for path in (a.clauses, a.spec):
        if not os.path.isfile(path):
            print(f"ERROR {path} does not exist yet: run the spec-intake skill first")
            sys.exit(1)
    with open(a.spec, encoding="utf-8") as f:
        spec = norm(f.read())
    with open(a.clauses, encoding="utf-8") as f:
        clauses = json.load(f)["clauses"]
    errors, seen = [], {}
    for c in clauses:
        text = norm(c.get("text", ""))
        if not text or text not in spec:
            errors.append(f"ERROR {c['id']} text is not verbatim in {a.spec}: quote the spec exactly")
        key = (text, c.get("section", ""))
        seen.setdefault(key, []).append(c)
    for (_, section), group in seen.items():
        if len(group) < 2:
            continue
        aspects = [c.get("aspect", "") for c in group]
        if "" in aspects or len(set(aspects)) < len(aspects):
            ids = " ".join(c["id"] for c in group)
            errors.append(f"ERROR {ids} share text and section {section!r}: give each a distinct aspect")
    print(f"quotes checked={len(clauses)} errors={len(errors)}")
    for e in errors:
        print(e)
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
