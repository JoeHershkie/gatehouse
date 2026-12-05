import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { actor, buy, call, errorCode, member, shop, startHarness, type Harness, type OrderBody } from "./fixture.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(() => h.close());

interface ListBody<T> {
  items: T[];
  next_cursor: string | null;
}

test("an order is visible to its buyer with codes, to org members without codes, and to nobody else", async () => {
  const s = await shop(h.db, { priceCents: 0 });
  const b = await actor(h.db);
  const created = (await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }])).json<OrderBody>();
  const url = `/api/orders/${created.order.id}`;
  const mine = await call(h.app, b, "GET", url);
  assert.equal(mine.statusCode, 200);
  assert.ok(mine.json<OrderBody>().tickets[0]?.code);
  const staff = await member(h.db, s.org.id, "staff");
  const seen = await call(h.app, staff, "GET", url);
  assert.equal(seen.statusCode, 200);
  assert.equal(seen.json<OrderBody>().tickets[0]?.code, undefined);
  assert.equal((await call(h.app, s.owner, "GET", url)).statusCode, 200);
  const other = await shop(h.db);
  const foreign = await call(h.app, other.owner, "GET", url);
  assert.equal(foreign.statusCode, 404);
  assert.equal(errorCode(foreign), "not_found");
  assert.equal((await call(h.app, await actor(h.db), "GET", url)).statusCode, 404);
});

test("GET /api/me/orders pages the caller's orders oldest first", async () => {
  const s = await shop(h.db);
  const b = await actor(h.db);
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) ids.push((await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }])).json<OrderBody>().order.id);
  await buy(h.app, await actor(h.db), s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
  const first = (await call(h.app, b, "GET", "/api/me/orders?limit=2")).json<ListBody<{ id: string; items: unknown[] }>>();
  assert.deepEqual(
    first.items.map((o) => o.id),
    ids.slice(0, 2),
  );
  assert.equal(first.items[0]?.items.length, 1);
  assert.ok(first.next_cursor);
  const second = (await call(h.app, b, "GET", `/api/me/orders?limit=2&cursor=${encodeURIComponent(first.next_cursor)}`)).json<
    ListBody<{ id: string }>
  >();
  assert.deepEqual(
    second.items.map((o) => o.id),
    ids.slice(2),
  );
  assert.equal(second.next_cursor, null);
  assert.equal((await call(h.app, b, "GET", "/api/me/orders?limit=0")).statusCode, 400);
  assert.equal((await call(h.app, b, "GET", "/api/me/orders?cursor=forged")).statusCode, 400);
});

test("GET /api/orgs/{orgId}/orders lists the org's orders for owner and staff only", async () => {
  const s = await shop(h.db);
  const b = await actor(h.db);
  const id = (await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }])).json<OrderBody>().order.id;
  const staff = await member(h.db, s.org.id, "staff");
  for (const who of [s.owner, staff]) {
    const res = await call(h.app, who, "GET", `/api/orgs/${s.org.id}/orders`);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      res.json<ListBody<{ id: string }>>().items.map((o) => o.id),
      [id],
    );
  }
  assert.equal((await call(h.app, b, "GET", `/api/orgs/${s.org.id}/orders`)).statusCode, 404);
});

test("GET /api/me/tickets lists tickets held by the caller's email, case-insensitively, with codes", async () => {
  const s = await shop(h.db, { priceCents: 0 });
  const b = await actor(h.db, { email: `Mixed.${Date.now()}@Example.test` });
  await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }]);
  await h.db.query("UPDATE tickets SET holder_email = lower(holder_email) WHERE holder_email = $1", [b.user.email]);
  const res = await call(h.app, b, "GET", "/api/me/tickets");
  assert.equal(res.statusCode, 200);
  const body = res.json<ListBody<{ code: string; event_id: string }>>();
  assert.equal(body.items.length, 2);
  assert.ok(body.items.every((t) => t.code && t.event_id === s.event.id));
});

test("an id with a NUL byte names nothing: 404, not 400", async () => {
  const a = await actor(h.db);
  const s = await shop(h.db);
  const urls: ["GET" | "POST" | "DELETE", string][] = [
    ["GET", "/api/orders/a%00b"],
    ["POST", "/api/orders/a%00b/cancel"],
    ["GET", "/api/orgs/a%00b/orders"],
    ["GET", `/api/events/${s.event.id}/ticket-types/a%00b/waitlist/me`],
    ["POST", `/api/events/a%00b/ticket-types/${s.tt.id}/waitlist`],
    ["DELETE", `/api/events/${s.event.id}/ticket-types/a%00b/waitlist`],
  ];
  for (const [method, url] of urls) {
    const res = await call(h.app, a, method, url);
    assert.equal(res.statusCode, 404, `${method} ${url}`);
  }
  const pay = await call(h.app, a, "POST", "/api/orders/a%00b/pay", { card_number: "4242424242424242" });
  assert.equal(pay.statusCode, 404);
  const order = await call(h.app, a, "POST", "/api/events/a%00b/orders", { items: [] }, { "idempotency-key": "k" });
  assert.equal(order.statusCode, 404);
});
