#!/usr/bin/env python3
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

CRASH = re.compile(
    r"Server error|\[5\d\d\]|Network Error|Connection (refused|reset|aborted)|"
    r"RemoteDisconnected|Read timed out|Max retries exceeded|Schema Loading Error|"
    r"Failed to load specification",
    re.IGNORECASE,
)


def load_known(path: Path) -> list[tuple[str, re.Pattern[str], str]]:
    known: list[tuple[str, re.Pattern[str], str]] = []
    if not path.exists():
        return known
    for n, raw in enumerate(path.read_text().splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.split(" | ", 2)]
        if len(parts) != 3 or not all(parts):
            sys.exit(f"{path}:{n}: want 'check text | operation regex | reason', got: {raw}")
        known.append((parts[0], re.compile(parts[1]), parts[2]))
    return known


def main() -> int:
    junit, known_path = Path(sys.argv[1]), Path(sys.argv[2])
    strict = len(sys.argv) > 3 and sys.argv[3] == "1"
    if not junit.exists():
        print(f"fuzz triage: no report at {junit}: Schemathesis did not run to the end")
        return 1
    known = load_known(known_path)
    crashes, advisories, ignored = [], [], []
    for case in ET.parse(junit).getroot().iter("testcase"):
        op = case.get("name", "?")
        for el in list(case.iter("failure")) + list(case.iter("error")):
            text = " ".join(filter(None, [el.get("message"), el.text]))
            lines = [l.strip() for l in text.strip().splitlines()]
            title = next((l[2:] for l in lines if l.startswith("- ")), lines[0] if lines else el.tag)
            part = next((l for l in lines if l.startswith("Invalid component:")), "")
            first = f"{title}{'; ' + part if part else ''}"[:220]
            if el.tag == "error" or CRASH.search(text):
                crashes.append(f"{op}: {first}")
                continue
            hit = next((k for k in known if k[0].lower() in text.lower() and k[1].search(op)), None)
            if hit:
                ignored.append(f"{op}: {hit[0]} ({hit[2]})")
            else:
                advisories.append(f"{op}: {first}")
    for title, items in (("CRASH / 5xx (fails the gate)", crashes),
                         ("ADVISORY (read each: fix the app, or add a known false positive with a reason)", advisories),
                         ("known false positives, ignored", ignored)):
        if items:
            print(f"fuzz triage: {title}: {len(items)}")
            for i in items:
                print(f"  - {i}")
    if crashes:
        return 1
    if advisories:
        return 1 if strict else 2
    print("fuzz triage: no crash, no 5xx, no unexplained finding")
    return 0


if __name__ == "__main__":
    sys.exit(main())
