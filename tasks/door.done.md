# door: done

Landed on main: eb3957f, 7bf4330 (routes and tests), a35420b (ADR 0300), the upload-limit fix, d84a711 (check-in code length), 71448e9 (needs).

Acceptance, checked against this worktree's stack rebased on 71448e9:
- Every conformance test naming a door clause (C-424 to C-483) passes: attendees, checkin, covers, csv-import, csv-export and load/checkin, 81 of 81, run twice at concurrency 6. `load/latency` C-544 (attendee list p95) passes.
- `make verify` green through `scripts/land.sh`.
- Unit tests: CSV export escaping and import parsing (`tests/unit/door/csv.test.ts`), PNG/JPEG magic bytes (`tests/unit/door/image.test.ts`), upload truncation guard (`tests/unit/door/upload.test.ts`). Database tests in `tests/db/door/`.

Stubbed: nothing.

Bugs found on the running stack, each fixed with a test that failed first:
- An upload whose last chunk crossed the limit was silently cut to exactly the limit and accepted (one 1,048,577-byte import returned 200). @fastify/multipart's `toBuffer()` can finish before it checks `truncated`. `readUpload` now checks `part.file.truncated`.
- A 100,000-character check-in code returned 400. It is now 404 (unknown code), as C-557 expects.
- Upload errors are answered after the rest of the request body is drained (bounded), so clients still sending get the error body instead of a reset socket.

Open, outside door (see tasks/door.needs.md): the app-wide JSON 413 socket race in src/app.ts (C-047), the ADR index row, and four ambiguity readings to record.
