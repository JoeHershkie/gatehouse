import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { testPool } from "../helpers.ts";
import { bearer, buildPaidOrder, buildWorld, buyAndPay, startApp } from "./fixtures.ts";

const db = testPool();
let app: FastifyInstance;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

interface LedgerBody {
  items: { id: string; org_id: string; order_id: string; type: string; amount_cents: number; created_at: string }[];
  next_cursor: string | null;
  summary: { gross_cents: number; refunded_cents: number; net_cents: number; fees_cents: number; tax_cents: number };
}

test("the ledger pages oldest first and the summary covers the whole org on every page", async () => {
  const w = await buildWorld(db, { priceCents: 1000 });
  const orders = [];
  for (let i = 1; i <= 5; i++) orders.push(await buildPaidOrder(db, w, i));
  const first = orders[0];
  assert.ok(first);
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${w.org.id}/orders/${first.id}/refunds`,
    headers: { ...bearer(w.ownerToken), "idempotency-key": "ledger-test" },
    payload: { ticket_ids: first.ticketIds },
  });
  assert.equal(res.statusCode, 201);

  const expected = { gross_cents: 15_000, refunded_cents: 1_000, net_cents: 14_000, fees_cents: 0, tax_cents: 0 };
  const seen: LedgerBody["items"] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const url: string = `/api/orgs/${w.org.id}/ledger?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = await app.inject({ method: "GET", url, headers: bearer(w.ownerToken) });
    assert.equal(page.statusCode, 200);
    const body: LedgerBody = page.json<LedgerBody>();
    assert.deepEqual(body.summary, expected);
    assert.ok(body.items.length <= 2);
    seen.push(...body.items);
    cursor = body.next_cursor;
    pages++;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(
    seen.map((e) => [e.order_id, e.type, e.amount_cents]),
    [...orders.map((o) => [o.id, "payment", o.totalCents]), [first.id, "refund", 1000]],
  );
  assert.ok(seen.every((e) => e.org_id === w.org.id && /Z$/.test(e.created_at)));
  assert.deepEqual(Object.keys(seen[0] ?? {}).sort(), ["amount_cents", "created_at", "id", "order_id", "org_id", "type"]);
});

test("an empty ledger has a zero summary, and limit and cursor are validated after access", async () => {
  const w = await buildWorld(db);
  const empty = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger`, headers: bearer(w.ownerToken) });
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json(), { items: [], next_cursor: null, summary: { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 } });

  for (const q of ["limit=0", "limit=abc", "cursor=forged"]) {
    const res = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger?${q}`, headers: bearer(w.ownerToken) });
    assert.equal(res.statusCode, 400, q);
  }
  const big = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger?limit=1000`, headers: bearer(w.ownerToken) });
  assert.equal(big.statusCode, 200);

  const staff = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger?limit=0`, headers: bearer(w.staffToken) });
  assert.equal(staff.statusCode, 403);
  const outsider = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger?limit=0`, headers: bearer(w.outsiderToken) });
  assert.equal(outsider.statusCode, 404);
  const anonymous = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger` });
  assert.equal(anonymous.statusCode, 401);
});

test("a cursor from another org's ledger is rejected", async () => {
  const a = await buildWorld(db, { priceCents: 100 });
  const b = await buildWorld(db);
  await buildPaidOrder(db, a, 1);
  await buildPaidOrder(db, a, 1);
  const page = await app.inject({ method: "GET", url: `/api/orgs/${a.org.id}/ledger?limit=1`, headers: bearer(a.ownerToken) });
  const cursor = page.json<LedgerBody>().next_cursor;
  assert.ok(cursor);
  const res = await app.inject({ method: "GET", url: `/api/orgs/${b.org.id}/ledger?cursor=${encodeURIComponent(cursor)}`, headers: bearer(b.ownerToken) });
  assert.equal(res.statusCode, 400);
});

test("a ledger read while payments and refunds commit answers items and summary from one moment (C-400, C-402)", async () => {
  const w = await buildWorld(db, { priceCents: 1000, quantity: 5000, feeCents: 50, taxRateBps: 1000 });
  const existing = [];
  for (let i = 0; i < 30; i++) existing.push(await buyAndPay(app, w, 2));

  let racing = true;
  const mismatches: string[] = [];
  let reads = 0;
  const reader = async (): Promise<void> => {
    while (racing) {
      const res = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger?limit=1000`, headers: bearer(w.ownerToken) });
      assert.equal(res.statusCode, 200);
      const body = res.json<LedgerBody>();
      reads++;
      const sum = (type: string) => body.items.filter((e) => e.type === type).reduce((s, e) => s + e.amount_cents, 0);
      const seen = { gross: sum("payment"), refunded: sum("refund") };
      if (seen.gross !== body.summary.gross_cents || seen.refunded !== body.summary.refunded_cents) {
        mismatches.push(`${JSON.stringify(seen)} vs ${JSON.stringify(body.summary)}`);
      }
    }
  };
  const readers = Array.from({ length: 4 }, reader);
  const writes: Promise<unknown>[] = [];
  for (const [i, o] of existing.entries()) {
    writes.push(buyAndPay(app, w, 1));
    writes.push(
      app.inject({
        method: "POST",
        url: `/api/orgs/${w.org.id}/orders/${o.id}/refunds`,
        headers: { ...bearer(w.ownerToken), "idempotency-key": `ledger-race-${i}` },
        payload: { ticket_ids: [o.ticketIds[0]] },
      }),
    );
  }
  await Promise.all(writes);
  racing = false;
  await Promise.all(readers);
  assert.ok(reads > 0);
  assert.deepEqual(mismatches, [], `${mismatches.length} of ${reads} reads disagreed with their own summary`);
});
