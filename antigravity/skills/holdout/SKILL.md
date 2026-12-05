---
name: holdout
description: Write or extend the hidden holdout test suite in holdout/ from spec/ only, black-box over HTTP. Use when asked to write, extend or rerun the holdout suite.
---

# Holdout suite

Goal: catch an app that was built to pass the visible conformance tests instead of the spec. Claude wrote those tests and the app, so read the spec as a hostile, literal grader would, not the way Claude would.

1. Read every file in `spec/` top to bottom. Do not open `app/`, any app source, or any test that is not yours.
2. List every testable sentence. For each one, think of the edge a lazy implementation would miss: boundaries (0, 1, max, max+1), empty and missing fields, wrong types, unknown ids, duplicate requests, auth missing / wrong / another user's, ordering and pagination, status codes and error bodies exactly as the spec words them, concurrency where the spec promises uniqueness or counts.
3. Write the suite in `holdout/`, black-box against `BASE_URL` (fall back to `CONFORMANCE_BASE_URL`, then to the address the spec gives). Use the language and runner the spec's stack suggests; if unsure, Node 20+ with the built-in `node:test` and `fetch`, no dependencies. At least one test per clause id in `spec/clauses.json`; every test title starts with its clause id, e.g. `C12: rejects negative amount with 400`. Each test must create its own data (unique names), so tests can run in any order and more than once.
4. Write `holdout/run.sh` (bash, executable). Run from the root of an app checkout, it runs the suite against `BASE_URL` and writes `docs/audit/holdout.md` in that checkout containing only: the pass and fail counts and the sorted list of failing clause ids. Never test names, requests, bodies or assertions: builders read that file and must only learn which clause to reread. It exits 0 when it wrote the file, whatever the results.
5. If `.base_url` exists, run the suite against it (`BASE_URL=$(cat .base_url)`) to fix bugs in your tests. A failure is a test bug only if the spec does not support your expectation; otherwise it is a real finding, keep the test.
6. Write `holdout/NOTES.md`: clauses you could not test and why, and every ambiguity with the reading you chose.

When a twist arrives, `spec/` gains the new text: add tests for every changed or new clause and update tests the twist makes wrong.
