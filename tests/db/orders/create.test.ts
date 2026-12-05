import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { buildEvent, buildTicketType } from "../../../src/shared/builders.ts";
import { many, one } from "../../../src/shared/db.ts";
import { actor, buy, call, counters, errorCode, shop, startHarness, type Harness, type OrderBody } from "./fixture.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(() => h.close());

test("50 concurrent orders at a type with 10 left hold exactly 10 units", async () => {
  const s = await shop(h.db, { quantity: 12 });
  const early = await actor(h.db);
  assert.equal((await buy(h.app, early, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }])).statusCode, 201);
  const buyers = await Promise.all(Array.from({ length: 50 }, () => actor(h.db)));
  const results = await Promise.all(buyers.map((b) => buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }])));
  const ok = results.filter((r) => r.statusCode === 201);
  const soldOut = results.filter((r) => r.statusCode === 409 && errorCode(r) === "sold_out");
  assert.equal(ok.length, 10);
  assert.equal(soldOut.length, 40);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 12, issued: 0 });
});

test("a pending order holds inventory and returns expires_at, with no tickets yet", async () => {
  const s = await shop(h.db, { quantity: 5, priceCents: 1000 });
  const b = await actor(h.db);
  const before = Date.now();
  const res = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }]);
  assert.equal(res.statusCode, 201);
  const body = res.json<OrderBody>();
  assert.equal(body.order.status, "pending");
  assert.equal(body.order.total_cents, 2000);
  assert.deepEqual(body.tickets, []);
  assert.ok(body.order.expires_at);
  const expires = Date.parse(body.order.expires_at);
  assert.ok(expires >= before + 590_000 && expires <= Date.now() + 610_000);
  assert.match(body.order.expires_at, /\.\d{3}Z$/);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 2, issued: 0 });
});

test("orders are all or nothing: one short line holds nothing", async () => {
  const s = await shop(h.db, { quantity: 5 });
  const other = await buildTicketType(h.db, s.event.id, { name: "VIP", quantity: 1 });
  const b = await actor(h.db);
  const res = await buy(h.app, b, s.event.id, [
    { ticket_type_id: s.tt.id, quantity: 2 },
    { ticket_type_id: other.id, quantity: 2 },
  ]);
  assert.equal(res.statusCode, 409);
  assert.equal(errorCode(res), "sold_out");
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 0, issued: 0 });
  assert.deepEqual(await counters(h.db, other.id), { reserved: 0, issued: 0 });
});

test("draft, cancelled and unknown events are 404", async () => {
  const b = await actor(h.db);
  for (const status of ["draft", "cancelled"] as const) {
    const s = await shop(h.db, { status });
    const res = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
    assert.equal(res.statusCode, 404, status);
  }
  const res = await buy(h.app, b, "no-such-event", [{ ticket_type_id: "x", quantity: 1 }]);
  assert.equal(res.statusCode, 404);
  assert.equal(errorCode(res), "not_found");
});

test("a ticket type from another event is 400 validation_error", async () => {
  const s = await shop(h.db);
  const elsewhere = await shop(h.db);
  const res = await buy(h.app, await actor(h.db), s.event.id, [{ ticket_type_id: elsewhere.tt.id, quantity: 1 }]);
  assert.equal(res.statusCode, 400);
  assert.equal(errorCode(res), "validation_error");
});

test("lines of one type are summed against max_per_order", async () => {
  const s = await shop(h.db, { maxPerOrder: 3 });
  const b = await actor(h.db);
  const over = await buy(h.app, b, s.event.id, [
    { ticket_type_id: s.tt.id, quantity: 2 },
    { ticket_type_id: s.tt.id, quantity: 2 },
  ]);
  assert.equal(over.statusCode, 400);
  assert.equal(errorCode(over), "max_per_order_exceeded");
  const ok = await buy(h.app, b, s.event.id, [
    { ticket_type_id: s.tt.id, quantity: 1 },
    { ticket_type_id: s.tt.id, quantity: 2 },
  ]);
  assert.equal(ok.statusCode, 201);
  assert.deepEqual(ok.json<OrderBody>().order.items, [{ ticket_type_id: s.tt.id, quantity: 3, unit_price_cents: 2500, seats: null }]);
});

test("an order split into 150 one-unit lines of one type is one order of 150", async () => {
  const s = await shop(h.db, { quantity: 1000, maxPerOrder: 1000, priceCents: 100 });
  const b = await actor(h.db);
  const res = await buy(h.app, b, s.event.id, Array.from({ length: 150 }, () => ({ ticket_type_id: s.tt.id, quantity: 1 })));
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.json<OrderBody>().order.items, [{ ticket_type_id: s.tt.id, quantity: 150, unit_price_cents: 100, seats: null }]);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 150, issued: 0 });
});

test("more than 10,000 lines is 400 validation_error", async () => {
  const s = await shop(h.db, { quantity: 1000, maxPerOrder: 1000, priceCents: 100 });
  const b = await actor(h.db);
  const res = await buy(h.app, b, s.event.id, Array.from({ length: 10_001 }, () => ({ ticket_type_id: s.tt.id, quantity: 1 })));
  assert.equal(res.statusCode, 400);
  assert.equal(errorCode(res), "validation_error");
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 0, issued: 0 });
});

test("malformed bodies are 400 validation_error", async () => {
  const s = await shop(h.db);
  const b = await actor(h.db);
  for (const items of [[], [{ ticket_type_id: s.tt.id, quantity: 0 }], [{ ticket_type_id: s.tt.id, quantity: "1" }], [{ quantity: 1 }], "x"]) {
    const res = await call(h.app, b, "POST", `/api/events/${s.event.id}/orders`, { items }, { "idempotency-key": "k" });
    assert.equal(res.statusCode, 400, JSON.stringify(items));
    assert.equal(errorCode(res), "validation_error");
  }
  const bad = await h.app.inject({
    method: "POST",
    url: `/api/events/${s.event.id}/orders`,
    headers: { authorization: `Bearer ${b.token}`, "content-type": "application/json", "idempotency-key": "k" },
    payload: "{not json",
  });
  assert.equal(bad.statusCode, 400);
});

test("ordering outside the sales window or after the event started is 409 sales_closed", async () => {
  const s = await shop(h.db);
  const b = await actor(h.db);
  await h.db.query("UPDATE ticket_types SET sales_start = now() + interval '1 day' WHERE id = $1", [s.tt.id]);
  let res = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
  assert.equal(errorCode(res), "sales_closed");
  await h.db.query("UPDATE ticket_types SET sales_start = NULL, sales_end = now() - interval '1 minute' WHERE id = $1", [s.tt.id]);
  res = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
  assert.equal(errorCode(res), "sales_closed");
  const started = await buildEvent(h.db, s.org.id, { startsAt: new Date(Date.now() - 60_000) });
  const tt = await buildTicketType(h.db, started.id);
  res = await buy(h.app, b, started.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  assert.equal(res.statusCode, 409);
  assert.equal(errorCode(res), "sales_closed");
});

test("a free order is created paid with tickets and writes no ledger entry", async () => {
  const s = await shop(h.db, { priceCents: 0 });
  const b = await actor(h.db, { name: "Free Rider" });
  const res = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }]);
  assert.equal(res.statusCode, 201);
  const body = res.json<OrderBody>();
  assert.equal(body.order.status, "paid");
  assert.equal(body.order.expires_at, null);
  assert.equal(body.tickets.length, 2);
  for (const t of body.tickets) {
    assert.equal(t.holder_email, b.user.email);
    assert.ok(t.code && t.code.length >= 22);
  }
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 0, issued: 2 });
  const ledger = await many(h.db, "SELECT 1 FROM ledger_entries WHERE order_id = $1", [body.order.id]);
  assert.equal(ledger.length, 0);
});

test("the same key and body replays the stored response, however lines are split or ordered", async () => {
  const s = await shop(h.db);
  const vip = await buildTicketType(h.db, s.event.id, { name: "VIP", priceCents: 9000 });
  const b = await actor(h.db);
  const first = await buy(h.app, b, s.event.id, [
    { ticket_type_id: s.tt.id, quantity: 2 },
    { ticket_type_id: vip.id, quantity: 1 },
  ], "key-1");
  assert.equal(first.statusCode, 201);
  const again = await buy(h.app, b, s.event.id, [
    { ticket_type_id: vip.id, quantity: 1 },
    { ticket_type_id: s.tt.id, quantity: 1 },
    { ticket_type_id: s.tt.id, quantity: 1 },
  ], "key-1");
  assert.equal(again.statusCode, 201);
  assert.deepEqual(again.json(), first.json());
  const count = await one<{ n: number }>(h.db, "SELECT count(*)::int AS n FROM orders WHERE user_id = $1", [b.user.id]);
  assert.equal(count?.n, 1);
  const conflict = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 3 }], "key-1");
  assert.equal(conflict.statusCode, 409);
  assert.equal(errorCode(conflict), "idempotency_conflict");
  const otherUser = await buy(h.app, await actor(h.db), s.event.id, [{ ticket_type_id: s.tt.id, quantity: 3 }], "key-1");
  assert.equal(otherUser.statusCode, 201);
});

test("a reused key with a body that is itself invalid is 400, not 409 idempotency_conflict", async () => {
  const s = await shop(h.db, { maxPerOrder: 3 });
  const other = await shop(h.db);
  const b = await actor(h.db);
  assert.equal((await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "reuse")).statusCode, 201);
  const tooMany = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 4 }], "reuse");
  assert.equal(tooMany.statusCode, 400);
  assert.equal(errorCode(tooMany), "max_per_order_exceeded");
  const foreign = await buy(h.app, b, s.event.id, [{ ticket_type_id: other.tt.id, quantity: 1 }], "reuse");
  assert.equal(foreign.statusCode, 400);
  assert.equal(errorCode(foreign), "validation_error");
  const valid = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }], "reuse");
  assert.equal(valid.statusCode, 409);
  assert.equal(errorCode(valid), "idempotency_conflict");
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 1, issued: 0 });
});

test("a failed request does not use up its key", async () => {
  const s = await shop(h.db, { quantity: 1 });
  const b = await actor(h.db);
  const failed = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }], "retry-me");
  assert.equal(errorCode(failed), "sold_out");
  const ok = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "retry-me");
  assert.equal(ok.statusCode, 201);
});

test("concurrent requests with one key make exactly one order", async () => {
  const s = await shop(h.db);
  const b = await actor(h.db);
  const results = await Promise.all(
    Array.from({ length: 20 }, () => buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "same")),
  );
  assert.ok(results.every((r) => r.statusCode === 201));
  assert.equal(new Set(results.map((r) => r.json<OrderBody>().order.id)).size, 1);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 1, issued: 0 });
});

test("the Idempotency-Key header is required and must be 1 to 255 printable ASCII", async () => {
  const s = await shop(h.db);
  const b = await actor(h.db);
  const items = { items: [{ ticket_type_id: s.tt.id, quantity: 1 }] };
  const url = `/api/events/${s.event.id}/orders`;
  const variants: Record<string, string>[] = [{}, { "idempotency-key": "" }, { "idempotency-key": "x".repeat(256) }, { "idempotency-key": "café" }];
  for (const headers of variants) {
    const res = await call(h.app, b, "POST", url, items, headers);
    assert.equal(res.statusCode, 400, JSON.stringify(headers));
    assert.equal(errorCode(res), "validation_error");
  }
  assert.equal((await call(h.app, b, "POST", url, items, { "idempotency-key": "x".repeat(255) })).statusCode, 201);
});

test("orders need a token", async () => {
  const s = await shop(h.db);
  const res = await h.app.inject({ method: "POST", url: `/api/events/${s.event.id}/orders`, payload: { items: [] } });
  assert.equal(res.statusCode, 401);
});
