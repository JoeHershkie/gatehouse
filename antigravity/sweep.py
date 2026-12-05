#!/usr/bin/env python3
"""Copy Antigravity (Gemini) sessions that worked in the Gemini room into transcripts/antigravity/, redacted.

Antigravity keeps one folder per conversation under ~/.gemini/antigravity*/brain/<id>/, with the full log at
.system_generated/logs/transcript_full.jsonl (checked on Joey's Mac for the app, 2026-12-05) plus plan/task markdown.
A conversation is ours if any of its files mention the room's path. Manual exports (the chat's ... menu,
Export, saved as markdown into gemini-room/transcripts/) are copied too.
Usage: sweep.py <room> <out>
"""
import importlib.util, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("ct", HERE.parent / ".claude" / "hooks" / "capture_transcript.py")
ct = importlib.util.module_from_spec(spec); spec.loader.exec_module(ct)

room, out = Path(sys.argv[1]).resolve(), Path(sys.argv[2])
secrets = ct.env_secrets()
needle = str(room)
# Conversations that touched the room but are not hackathon work (the setup check on 2026-12-05).
SKIP = {"7362b2b7-b59f-425a-81ae-9985b4bcd1bf"}
n = 0
for base in sorted(Path.home().glob(".gemini/antigravity*/brain")):
    for conv in sorted(p for p in base.iterdir() if p.is_dir() and p.name not in SKIP):
        files = [f for f in conv.rglob("*") if f.is_file() and f.suffix in (".jsonl", ".md", ".json") and f.stat().st_size < 50_000_000]
        if not any(needle in f.read_text(errors="replace") for f in files):
            continue
        for f in files:
            if "scratch" in f.parts or "chunks" in f.parts:  # chunks/ duplicate transcript*.jsonl
                continue
            ct.copy_file(f, out / f"{base.parent.name}-{conv.name}" / f.relative_to(conv), secrets); n += 1
for f in sorted((room / "transcripts").glob("*.md")):
    ct.copy_file(f, out / "exported" / f.name, secrets); n += 1
(out / "README.md").parent.mkdir(parents=True, exist_ok=True)
(out / "README.md").write_text(
    "# Gemini (Antigravity) sessions\n\nGemini 4 Neon wrote the holdout suite and ran second adversarial audits from a separate room "
    "that held only a read-only copy of the spec (antigravity/GEMINI.md, antigravity/skills/). One folder per conversation, "
    "copied from Antigravity's local store and redacted; `exported/` holds chats exported by hand.\n")
print(f"sweep: copied {n} Antigravity files into {out}")
if n == 0:
    print("sweep: WARN found no room sessions; export each Gemini chat by hand (... menu, Export) into gemini-room/transcripts/", file=sys.stderr)
