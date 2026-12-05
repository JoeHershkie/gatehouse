#!/usr/bin/env python3
"""Write transcripts/INDEX.md: one row per session with start time, turns,
tool calls, subagents and the first prompt, so a judge can pick what to read."""
import json, sys
from pathlib import Path

RAW = Path("transcripts/raw")
if not RAW.is_dir():
    sys.exit("transcript_index: no transcripts/raw. Run python3 .claude/hooks/capture_transcript.py --sweep first.")
rows = []
for f in sorted(RAW.glob("*.jsonl")):
    first, start, prompts, tools = "", "", 0, 0
    for line in f.read_text(errors="replace").splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        start = start or e.get("timestamp", "")
        msg = e.get("message") or {}
        content = msg.get("content")
        if e.get("type") == "user" and not e.get("isMeta"):
            text = content if isinstance(content, str) else " ".join(
                b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text")
            if text.strip() and not text.lstrip().startswith("<"):
                prompts += 1
                first = first or " ".join(text.split())[:120]
        if e.get("type") == "assistant" and isinstance(content, list):
            tools += sum(1 for b in content if isinstance(b, dict) and b.get("type") == "tool_use")
    subs = len(list((RAW / f.stem / "subagents").glob("*.jsonl"))) if (RAW / f.stem).is_dir() else 0
    rows.append((start, f.name, prompts, tools, subs, first.replace("|", "/")))
if not rows:
    sys.exit("transcript_index: no sessions in transcripts/raw; refusing to write an empty INDEX.md.")
rows.sort()
out = ["# Session transcripts", "",
       "Every Claude Code session that built this repo, captured automatically by `.claude/hooks/capture_transcript.py` and redacted for secrets. Raw JSONL is in `raw/`, readable HTML in `html/`.", "",
       "| Started (UTC) | Session | Prompts | Tool calls | Subagents | First prompt |", "|---|---|---|---|---|---|"]
if Path("transcripts/antigravity").is_dir():
    out[2] += " Gemini (Antigravity) sessions, which wrote the holdout suite and second audits, are in `antigravity/`."
out += [f"| {s[:16].replace('T', ' ')} | [{n[:8]}](raw/{n}) | {p} | {t} | {a} | {q} |" for s, n, p, t, a, q in rows]
Path("transcripts/INDEX.md").write_text("\n".join(out) + "\n")
print(f"indexed {len(rows)} sessions")
