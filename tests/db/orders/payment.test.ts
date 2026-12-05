import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { many, one } from "../../../src/shared/db.ts";
import { sweepExpiredOnce } from "../../../src/modules/orders/expiry.ts";
import {
  HOLD_SECONDS,
  actor,
  backdate,
  buy,
  call,
  counters,
  errorCode,
  member,
  shop,
  startHarness,
  type Harness,
  type OrderBody,
} from "./fixture.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(() => h.close());

async function pendingOrder(quantity = 2, priceCents = 1500) {
  const s = await shop(h.db, { quantity: 5, priceCents });
  const b = await actor(h.db);
  const res = await buy(h.app, b, s.event.id, [{ ticket_type_id: s.tt.id, quantity }]);
  assert.equal(res.statusCode, 201);
  return { ...s, buyer: b, orderId: res.json<OrderBody>().order.id };
}

const pay = (o: Awaited<ReturnType<typeof pendingOrder>>, card: unknown, who = o.buyer) =>
  call(h.app, who, "POST", `/api/orders/${o.orderId}/pay`, { card_number: card });

test("a good card pays: one ledger entry, one ticket per unit, last4 only", async () => {
  const o = await pendingOrder(3);
  await h.db.query(
    "INSERT INTO webhooks (id, org_id, url, event_types, secret) VALUES (gen_random_uuid()::text, $1, 'https://hooks.example.test/x', $2, 's')",
    [o.org.id, ["order.paid"]],
  );
  const res = await pay(o, "4242424242424242");
  assert.equal(res.statusCode, 200);
  const body = res.json<OrderBody>();
  assert.equal(body.order.status, "paid");
  assert.equal(body.order.card_last4, "4242");
  assert.equal(body.tickets.length, 3);
  assert.equal(new Set(body.tickets.map((t) => t.code)).size, 3);
  assert.ok(body.tickets.every((t) => t.holder_email === o.buyer.user.email && t.status === "valid"));
  const ledger = await many<{ type: string; amount_cents: number }>(h.db, "SELECT type, amount_cents FROM ledger_entries WHERE order_id = $1", [
    o.orderId,
  ]);
  assert.deepEqual(ledger, [{ type: "payment", amount_cents: 4500 }]);
  assert.deepEqual(await counters(h.db, o.tt.id), { reserved: 0, issued: 3 });
  const stored = await one<{ row: string }>(h.db, "SELECT row_to_json(o)::text AS row FROM orders o WHERE id = $1", [o.orderId]);
  assert.ok(!stored?.row.includes("4242424242424242"));
  const outbox = await many<{ type: string; payload: string }>(
    h.db,
    "SELECT type, payload::text AS payload FROM webhook_deliveries WHERE payload->'data'->'order'->>'id' = $1",
    [o.orderId],
  );
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0]?.type, "order.paid");
  assert.ok(!outbox[0]?.payload.includes('"code"'));
});

test("paying twice at once charges once and issues tickets once", async () => {
  const o = await pendingOrder(2);
  const results = await Promise.all(Array.from({ length: 10 }, () => pay(o, "4242424242424242")));
  assert.equal(results.filter((r) => r.statusCode === 200).length, 1);
  assert.ok(results.filter((r) => r.statusCode !== 200).every((r) => r.statusCode === 409 && errorCode(r) === "invalid_order_state"));
  const ledger = await many(h.db, "SELECT 1 FROM ledger_entries WHERE order_id = $1", [o.orderId]);
  assert.equal(ledger.length, 1);
  const tickets = await many(h.db, "SELECT 1 FROM tickets WHERE order_id = $1", [o.orderId]);
  assert.equal(tickets.length, 2);
});

test("a declined card is 402 and the order stays pending", async () => {
  const o = await pendingOrder();
  const res = await pay(o, "4000000000000002");
  assert.equal(res.statusCode, 402);
  assert.equal(errorCode(res), "payment_declined");
  const status = await one<{ status: string }>(h.db, "SELECT status FROM orders WHERE id = $1", [o.orderId]);
  assert.equal(status?.status, "pending");
  assert.equal((await pay(o, "4242424242424242")).statusCode, 200);
});

test("any other card value is 400 invalid_card; a missing one is validation_error", async () => {
  const o = await pendingOrder();
  for (const card of ["4111111111111111", "", "4242 4242 4242 4242"]) {
    const res = await pay(o, card);
    assert.equal(res.statusCode, 400);
    assert.equal(errorCode(res), "invalid_card");
  }
  const missing = await call(h.app, o.buyer, "POST", `/api/orders/${o.orderId}/pay`, {});
  assert.equal(errorCode(missing), "validation_error");
});

test("a card_number that is present but not a string is 400 invalid_card", async () => {
  const o = await pendingOrder();
  for (const card of [4242424242424242, null, true, {}, ["4242424242424242"]]) {
    const res = await pay(o, card);
    assert.equal(res.statusCode, 400);
    assert.equal(errorCode(res), "invalid_card");
  }
  assert.equal((await pay(o, "4242424242424242")).statusCode, 200);
});

test("only the buyer pays or cancels: org members get 403, anyone else 404", async () => {
  const o = await pendingOrder();
  const staff = await member(h.db, o.org.id, "staff");
  const stranger = await actor(h.db);
  assert.equal((await pay(o, "4242424242424242", staff)).statusCode, 403);
  assert.equal((await pay(o, "4242424242424242", o.owner)).statusCode, 403);
  assert.equal((await pay(o, "4242424242424242", stranger)).statusCode, 404);
  assert.equal((await call(h.app, staff, "POST", `/api/orders/${o.orderId}/cancel`)).statusCode, 403);
  assert.equal((await call(h.app, stranger, "POST", `/api/orders/${o.orderId}/cancel`)).statusCode, 404);
  assert.equal((await call(h.app, stranger, "POST", `/api/orders/nope/pay`, { card_number: "4242424242424242" })).statusCode, 404);
});

test("paying a paid or cancelled order is 409 invalid_order_state", async () => {
  const o = await pendingOrder();
  assert.equal((await pay(o, "4242424242424242")).statusCode, 200);
  const again = await pay(o, "4242424242424242");
  assert.equal(again.statusCode, 409);
  assert.equal(errorCode(again), "invalid_order_state");
  const c = await pendingOrder();
  assert.equal((await call(h.app, c.buyer, "POST", `/api/orders/${c.orderId}/cancel`)).statusCode, 200);
  assert.equal(errorCode(await pay(c, "4242424242424242")), "invalid_order_state");
});

test("cancelling releases the hold at once; cancelling twice is 409", async () => {
  const o = await pendingOrder(2);
  const res = await call(h.app, o.buyer, "POST", `/api/orders/${o.orderId}/cancel`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json<OrderBody>().order.status, "cancelled");
  assert.deepEqual(await counters(h.db, o.tt.id), { reserved: 0, issued: 0 });
  const again = await call(h.app, o.buyer, "POST", `/api/orders/${o.orderId}/cancel`);
  assert.equal(again.statusCode, 409);
  assert.equal(errorCode(again), "invalid_order_state");
});

test("paying or cancelling after expires_at is 409 and the order becomes expired", async () => {
  const o = await pendingOrder(2);
  await backdate(h.db, o.orderId);
  const res = await pay(o, "4242424242424242");
  assert.equal(res.statusCode, 409);
  assert.equal(errorCode(res), "invalid_order_state");
  const row = await one<{ status: string }>(h.db, "SELECT status FROM orders WHERE id = $1", [o.orderId]);
  assert.equal(row?.status, "expired");
  assert.deepEqual(await counters(h.db, o.tt.id), { reserved: 0, issued: 0 });
  const c = await pendingOrder(1);
  await backdate(h.db, c.orderId);
  assert.equal(errorCode(await call(h.app, c.buyer, "POST", `/api/orders/${c.orderId}/cancel`)), "invalid_order_state");
});

test("a read of an order past expires_at shows it expired and frees its units", async () => {
  const o = await pendingOrder(2);
  await backdate(h.db, o.orderId);
  const res = await call(h.app, o.buyer, "GET", `/api/orders/${o.orderId}`);
  assert.equal(res.json<OrderBody>().order.status, "expired");
  assert.deepEqual(await counters(h.db, o.tt.id), { reserved: 0, issued: 0 });
});

test("the sweeper expires due orders and frees their units", async () => {
  const o = await pendingOrder(2);
  await backdate(h.db, o.orderId);
  let swept = 1;
  while (swept > 0) swept = await sweepExpiredOnce(h.db, HOLD_SECONDS);
  const row = await one<{ status: string }>(h.db, "SELECT status FROM orders WHERE id = $1", [o.orderId]);
  assert.equal(row?.status, "expired");
  assert.deepEqual(await counters(h.db, o.tt.id), { reserved: 0, issued: 0 });
});

test("new orders reclaim units from holds that are due but not yet swept", async () => {
  const s = await shop(h.db, { quantity: 2 });
  const first = await buy(h.app, await actor(h.db), s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }]);
  await backdate(h.db, first.json<OrderBody>().order.id);
  const second = await buy(h.app, await actor(h.db), s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }]);
  assert.equal(second.statusCode, 201);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 2, issued: 0 });
});
