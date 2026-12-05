import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { buildTicketType } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one, withTx, type Pool } from "../../../src/shared/db.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { holdSeats } from "../../../src/modules/seats/hold.ts";
import { testPool } from "../helpers.ts";
import { pendingOrder, seatedShop, type SeatedShop } from "./fixture.ts";

let db: Pool;
let app: FastifyInstance;
before(async () => {
  db = testPool();
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config: { ...loadConfig(), logLevel: "silent" } }, await loadModules());
});
after(async () => {
  await app.close();
  await db.end();
});

interface SeatPage {
  items: { label: string; status: string }[];
  next_cursor: string | null;
}

const url = (s: SeatedShop, ttId = s.tt.id, eventId = s.event.id) => `/api/events/${eventId}/ticket-types/${ttId}/seats`;
const get = (path: string, query: Record<string, string> = {}) => app.inject({ method: "GET", url: path, query });

test("the seat map is public, in creation order, with labels as created and each seat's status", async () => {
  const s = await seatedShop(db, ["B2", "a1", "BAL-3", "C4"]);
  await withTx(db, async (c) => holdSeats(c, await pendingOrder(c, s), s.tt.id, ["A1"], "held"));
  await withTx(db, async (c) => holdSeats(c, await pendingOrder(c, s), s.tt.id, ["c4"], "sold"));
  const res = await get(url(s));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json<SeatPage>(), {
    items: [
      { label: "B2", status: "available" },
      { label: "a1", status: "held" },
      { label: "BAL-3", status: "available" },
      { label: "C4", status: "sold" },
    ],
    next_cursor: null,
  });
});

test("the seat map pages like every list: limit, cursor, and a cursor from another list is 400", async () => {
  const labels = Array.from({ length: 7 }, (_, i) => `S${i + 1}`);
  const s = await seatedShop(db, labels);
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const res = await get(url(s), cursor ? { limit: "3", cursor } : { limit: "3" });
    assert.equal(res.statusCode, 200);
    const page = res.json<SeatPage>();
    assert.ok(page.items.length <= 3);
    seen.push(...page.items.map((i) => i.label));
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual(seen, labels);
  const first = (await get(url(s), { limit: "2" })).json<SeatPage>();
  const other = await seatedShop(db, ["X1", "X2", "X3"]);
  assert.equal((await get(url(other), { cursor: first.next_cursor ?? "" })).statusCode, 400);
  assert.equal((await get(url(s), { limit: "0" })).statusCode, 400);
  assert.equal((await get(url(s), { cursor: "garbage" })).statusCode, 400);
  assert.equal((await get(url(s), { limit: "1000" })).json<SeatPage>().items.length, 7);
});

test("the seat map is 404 for an unseated type, an unpublished event, another event's type and unknown ids", async () => {
  const s = await seatedShop(db, ["A1"]);
  const plain = await buildTicketType(db, s.event.id);
  const draft = await seatedShop(db, ["A1"], "draft");
  const cancelled = await seatedShop(db, ["A1"], "cancelled");
  const other = await seatedShop(db, ["A1"]);
  for (const path of [
    url(s, plain.id),
    url(draft),
    url(cancelled),
    url(s, other.tt.id),
    url(s, "nope"),
    url(s, s.tt.id, "nope"),
    url(s, "%00"),
  ]) {
    const res = await get(path);
    assert.equal(res.statusCode, 404, path);
    assert.equal(res.json<{ error: { code: string } }>().error.code, "not_found");
  }
});

test("the seat map answers 404 before a bad page query", async () => {
  const s = await seatedShop(db, ["A1"], "draft");
  assert.equal((await get(url(s), { limit: "0" })).statusCode, 404);
});
