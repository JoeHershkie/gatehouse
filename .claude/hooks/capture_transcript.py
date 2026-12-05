#!/usr/bin/env python3
"""Copy Claude Code session transcripts into the repo, redacted.

Hook mode (default): reads the hook JSON on stdin and copies that session's
transcript plus its subagent traces and spilled tool results.
Sweep mode (--sweep): copies every session whose project folder belongs to
this repo or one of its worktrees, including worktrees outside the repo folder
(from `git worktree list`). Run it before the final commit.
"""
import json, os, re, shutil, sys
from pathlib import Path

import subprocess


def main_checkout(start):
    """Worktree sessions write into the main checkout, so removing a worktree never loses a transcript."""
    try:
        common = subprocess.run(["git", "-C", str(start), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                capture_output=True, text=True, timeout=5).stdout.strip()
        return Path(common).parent if common else Path(start)
    except Exception:
        return Path(start)


REPO = main_checkout(os.environ.get("CLAUDE_PROJECT_DIR") or Path(__file__).resolve().parents[2])
OUT = REPO / "transcripts" / "raw"
HOME = str(Path.home())
SECRET_NAME = re.compile(r"KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|DATABASE_URL|DSN", re.I)
PATTERNS = [
    re.compile(r"sk-ant-[A-Za-z0-9_\-]{20,}"),
    re.compile(r"sk-[A-Za-z0-9_\-]{32,}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{30,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{40,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"xox[baprs]-[A-Za-z0-9\-]{10,}"),
    re.compile(r"eyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S),
    re.compile(r"(?i)\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)://([^:/\s\"\\]+):([^@\s\"\\]+)@"),
]


def worktrees():
    """Every checkout of this repo still listed by git, wherever it lives."""
    try:
        out = subprocess.run(["git", "-C", str(REPO), "worktree", "list", "--porcelain"],
                             capture_output=True, text=True, timeout=10).stdout
    except Exception:
        out = ""
    paths = {Path(l[len("worktree "):]) for l in out.splitlines() if l.startswith("worktree ")}
    return sorted(paths | {REPO})


def env_secrets():
    vals = {v for k, v in os.environ.items() if SECRET_NAME.search(k) and len(v) >= 8}
    for name in (".env", ".env.local"):
        f = REPO / name
        if f.is_file():
            for line in f.read_text(errors="replace").splitlines():
                k, sep, v = line.partition("=")
                v = v.strip().strip("'\"")
                if sep and SECRET_NAME.search(k) and len(v) >= 8:
                    vals.add(v)
    return sorted(vals, key=len, reverse=True)


def redact(text, secrets):
    for s in secrets:
        text = text.replace(s, "[REDACTED]")
    for p in PATTERNS:
        text = p.sub("[REDACTED]", text)
    return text.replace(HOME, "~")


def copy_file(src, dst, secrets):
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    tmp.write_text(redact(src.read_text(errors="replace"), secrets))
    tmp.replace(dst)


def copy_session(transcript, secrets):
    transcript = Path(transcript)
    if not transcript.is_file():
        return 0
    n = 1
    copy_file(transcript, OUT / transcript.name, secrets)
    side = transcript.with_suffix("")
    if side.is_dir():
        for f in side.rglob("*"):
            if f.is_file():
                copy_file(f, OUT / side.name / f.relative_to(side), secrets)
                n += 1
    return n


def main():
    secrets = env_secrets()
    if "--sweep" in sys.argv:
        root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects"
        dirs = set()
        for wt in worktrees():
            dirs.update(root.glob(re.sub(r"[^A-Za-z0-9]", "-", str(wt)) + "*"))
        n = 0
        for d in sorted(dirs):
            for t in d.glob("*.jsonl"):
                n += copy_session(t, secrets)
        print(f"copied {n} files into {OUT}")
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    if payload.get("transcript_path"):
        copy_session(payload["transcript_path"], secrets)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"capture_transcript: {e}", file=sys.stderr)
    sys.exit(0)
