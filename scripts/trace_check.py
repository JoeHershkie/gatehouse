#!/usr/bin/env python3
"""Spec clause ledger check. Standard library only.

Usage: trace_check.py [--clauses docs/spec/clauses.json] [--tests tests/conformance]
                      [--junit results.xml ...] [--write docs/TRACEABILITY.md]

Fails (exit 1) when:
  - an active clause has no test that names its id, beyond the ledger's uncovered_at_most
  - uncovered_at_most is higher than the real uncovered count (lower it on purpose)
  - a test names an unknown id
  - tests name removed or superseded ids more often (counted per file and id) than the ledger's
    retired_tags_at_most, or less often (lower it on purpose). Within the limit each one is a WARNING:
    the intake sets the limit when it lands a twist, and the testwriter lowers it to 0 as it rewrites.
  - two clauses share an id, or a superseded clause points at a missing id
  - with --junit: a test that names an active clause failed or errored (a failure under a retired
    clause only is a WARNING: the twist changed that behaviour on purpose)
Clause ids are immutable: when spec text changes, retire the old id
(status "superseded", superseded_by "C-0xx") and add a new one. Stale tests then
count against retired_tags_at_most until they are rewritten.
"""
import argparse, json, os, re, sys
import xml.etree.ElementTree as ET

TAG = re.compile(r"\bC-\d{3,}\b")


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def scan(root):
    found = {}
    for d, _, files in os.walk(root):
        for name in files:
            p = os.path.join(d, name)
            try:
                text = open(p, encoding="utf-8").read()
            except (UnicodeDecodeError, OSError):
                continue
            for cid in set(TAG.findall(text)):
                found.setdefault(cid, set()).add(os.path.relpath(p))
    return found


def junit(paths):
    res = {}
    for p in paths:
        for case in ET.parse(p).getroot().iter("testcase"):  # nosemgrep: python.lang.security.use-defused-xml-parse.use-defused-xml-parse -- parses our own JUnit output; Python 3.7+ expat does not resolve external entities
            label = (case.get("classname") or "") + " " + (case.get("name") or "")
            bad = any(case.find(t) is not None for t in ("failure", "error"))
            skipped = case.find("skipped") is not None
            for cid in set(TAG.findall(label)):
                r = res.setdefault(cid, {"pass": 0, "fail": 0, "skip": 0})
                r["fail" if bad else "skip" if skipped else "pass"] += 1
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--clauses", default="docs/spec/clauses.json")
    ap.add_argument("--tests", default="tests/conformance")
    ap.add_argument("--junit", nargs="*", default=[])
    ap.add_argument("--write")
    a = ap.parse_args()

    if not os.path.isfile(a.clauses):
        print(f"ERROR {a.clauses} does not exist yet: run the spec-intake skill first")
        sys.exit(1)
    ledger = load(a.clauses)
    clauses = ledger["clauses"]
    errors = []
    ids = {}
    for c in clauses:
        if c["id"] in ids:
            errors.append(f"ERROR duplicate clause id {c['id']}: give the second clause a new id")
        ids[c["id"]] = c
    for c in clauses:
        st = c.get("status", "active")
        if st == "superseded" and c.get("superseded_by") not in ids:
            errors.append(f"ERROR {c['id']} is superseded but superseded_by names no clause")
    active = [c for c in clauses if c.get("status", "active") == "active"]
    tags = scan(a.tests) if os.path.isdir(a.tests) else {}
    results = junit(a.junit) if a.junit else {}

    retired = []
    for cid, files in sorted(tags.items()):
        c = ids.get(cid)
        where = ", ".join(sorted(files))
        if c is None:
            errors.append(f"ERROR test names unknown clause {cid} in {where}: fix the id or add the clause")
        elif c.get("status", "active") != "active":
            nxt = c.get("superseded_by")
            hint = f"rewrite the test against {nxt}" if nxt else "delete the test"
            retired += [f"{c.get('status')} clause {cid} in {f}: {hint}" for f in sorted(files)]
    rlimit = ledger.get("retired_tags_at_most", 0)
    warnings = []
    if len(retired) > rlimit:
        errors += [f"ERROR test names {r}" for r in retired]
        errors.append(f"ERROR {len(retired)} retired tags in tests (allowed {rlimit}): rewrite them, or the intake raises retired_tags_at_most at a twist")
    elif len(retired) < rlimit:
        errors.append(f"ERROR retired_tags_at_most is {rlimit} but only {len(retired)} retired tags remain: lower it to {len(retired)}")
    else:
        warnings += [f"WARNING retired, the testwriter rewrites it: test names {r}" for r in retired]

    uncovered = [c["id"] for c in active if c["id"] not in tags]
    limit = ledger.get("uncovered_at_most", 0)
    if len(uncovered) > limit:
        errors.append(
            f"ERROR {len(uncovered)} active clauses have no conformance test (allowed {limit}): "
            + " ".join(uncovered[:40]) + (" ..." if len(uncovered) > 40 else "")
        )
    elif len(uncovered) < limit:
        errors.append(f"ERROR uncovered_at_most is {limit} but only {len(uncovered)} are uncovered: lower it to {len(uncovered)}")

    def is_active(cid):
        return cid in ids and ids[cid].get("status", "active") == "active"
    failing = sorted(cid for cid, r in results.items() if r["fail"] and is_active(cid))
    for cid in failing:
        errors.append(f"ERROR clause {cid} has failing tests ({results[cid]['fail']} failed)")
    for cid in sorted(cid for cid, r in results.items() if r["fail"] and not is_active(cid)):
        warnings.append(f"WARNING retired clause {cid} has failing tests ({results[cid]['fail']}): expected after the twist, not an app bug")

    if a.write:
        rows = ["| Clause | Spec section | Requirement | Tests | Result |", "|---|---|---|---|---|"]
        for c in clauses:
            st = c.get("status", "active")
            r = results.get(c["id"])
            if st != "active":
                res = st + (f" by {c['superseded_by']}" if c.get("superseded_by") else "")
            elif c["id"] not in tags:
                res = "NO TEST"
            elif r is None:
                res = "not run"
            else:
                res = "FAIL" if r["fail"] else ("pass" if r["pass"] else "skipped")
            text = " ".join(c["text"].split()).replace("|", "\\|")
            text = text if len(text) <= 140 else text[:137] + "..."
            files = "<br>".join(sorted(tags.get(c["id"], []))) if st == "active" else ""
            rows.append(f"| {c['id']} | {c.get('section', '')} | {text} | {files} | {res} |")
        head = (
            f"# Spec traceability\n\nGenerated by scripts/trace_check.py. Do not edit by hand.\n\n"
            f"Spec version {ledger.get('spec_version', 1)}. {len(active)} active clauses, "
            f"{len(active) - len(uncovered)} with tests, {len(failing)} failing.\n\n"
        )
        os.makedirs(os.path.dirname(a.write) or ".", exist_ok=True)
        with open(a.write, "w", encoding="utf-8") as f:
            f.write(head + "\n".join(rows) + "\n")

    passed = sum(1 for c in active if results.get(c["id"], {}).get("pass") and not results[c["id"]]["fail"])
    print(f"clauses active={len(active)} tested={len(active) - len(uncovered)} passing={passed if results else 'n/a'} failing={len(failing)}")
    for w in warnings:
        print(w)
    for e in errors:
        print(e)
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
