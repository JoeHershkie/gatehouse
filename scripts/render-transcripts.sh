#!/usr/bin/env bash
# Final step before the last commit: sweep every session into transcripts/raw,
# render readable HTML, and scan for secrets. Fails if the scan finds any.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
python3 .claude/hooks/capture_transcript.py --sweep
[ -x antigravity/room.sh ] && { antigravity/room.sh sweep || echo "Antigravity sweep failed; export Gemini chats by hand (START-HERE, Gemini)" >&2; }
rm -rf transcripts/html
uvx claude-code-transcripts all -s transcripts/raw -o transcripts/html --include-agents -q || echo "HTML render failed; raw JSONL is still the deliverable" >&2
python3 scripts/transcript_index.py
if command -v gitleaks >/dev/null; then
  gitleaks dir transcripts --config .gitleaks.toml --redact --no-banner
else # the image gates/gate.sh pins and pulls
  docker run --rm -v "$PWD:/src:ro" -w /src "${IMG_GITLEAKS:-zricethezav/gitleaks:v8.30.1}" \
    dir transcripts --config .gitleaks.toml --redact --no-banner
fi
