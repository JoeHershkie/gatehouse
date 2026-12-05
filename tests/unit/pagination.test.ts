import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePage, setCursorKey, toPage } from "../../src/shared/pagination.ts";
import { ApiError } from "../../src/shared/errors.ts";

setCursorKey("unit-test-key");
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ seq: i + 1 }));

test("limit defaults to 50, caps at 100, rejects below 1 and non-integers", () => {
  assert.equal(parsePage({}, "s").limit, 50);
  assert.equal(parsePage({ limit: "500" }, "s").limit, 100);
  for (const bad of ["0", "-1", "abc", "1.5", ""]) {
    assert.throws(() => parsePage({ limit: bad }, "s"), (e) => e instanceof ApiError && e.status === 400);
  }
});

test("a cursor round-trips within its list and is rejected by another list or when tampered", () => {
  const req = parsePage({ limit: "2" }, "list-a");
  const page = toPage(rows(3), req, "list-a", (r) => r.seq);
  assert.deepEqual(page.items, [1, 2]);
  assert.ok(page.next_cursor);
  assert.equal(parsePage({ cursor: page.next_cursor }, "list-a").afterSeq, 2);
  assert.throws(() => parsePage({ cursor: page.next_cursor }, "list-b"), ApiError);
  assert.throws(() => parsePage({ cursor: `${page.next_cursor}x` }, "list-a"), ApiError);
  assert.throws(() => parsePage({ cursor: "not-a-cursor" }, "list-a"), ApiError);
});

test("the last page has a null next_cursor", () => {
  assert.equal(toPage(rows(2), parsePage({ limit: "2" }, "s"), "s", (r) => r).next_cursor, null);
});
