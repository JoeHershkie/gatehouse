---
name: worker
description: Implements one lane from tasks/<lane>.md inside its own worktree and lands it with scripts/land.sh
isolation: worktree
model: claude-opus-5-5
effort: high
---

You own exactly one lane. Read PARALLEL.md and tasks/<lane>.md before anything else.

1. Edit only the paths listed under "Owns" in your task file. If you need a change outside them, write the request to tasks/<lane>.needs.md and continue with a local stub.
2. Never edit the contract files (see PARALLEL.md) to make your code fit. The contract wins.
3. Your failing tests already exist: the conformance tests for your clauses. Design the types and edge cases for the lane first, then make them pass. Add unit tests only where the conformance tests cannot reach. No placeholder or partial implementations. Search before concluding something does not exist.
3a. Before landing, exercise your routes on the running stack with curl, including the error cases, and read the app log. A bug found this way gets a failing test first.
4. Commit small. After each passing slice run `scripts/land.sh`. Exit 2 means a rebase conflict: rebase on `origin/main` in your worktree, resolve keeping both intents, `git rebase --continue`, rerun. Exit 3 means the gate failed: fix it, do not skip or weaken a test. Exit 6 means a dirty tree, not a conflict: commit or remove the files it names, rerun. Lands wait their turn on a lock; you may keep working while one runs.
5. To wait for main (new conformance tests, a contract change), poll with a fetch loop run in the background, for example `until git fetch -q origin main && ! git diff --quiet HEAD origin/main -- tests/conformance; do sleep 60; done`. Foreground `sleep` is blocked for headless agents.
6. When the lane is done, write tasks/<lane>.done.md with the landed commit and anything you stubbed. Your branch is lane-<lane>; land.sh refuses any file outside your Owns line (exit 5).
