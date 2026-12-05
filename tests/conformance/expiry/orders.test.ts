import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectError, sleep } from "../lib/http.ts";
import { order, payReq, world } from "../lib/fixtures.ts";
import type { OrderBody, World } from "../lib/fixtures.ts";
import { cancelReq, entriesFor, getOrder, remaining } from "../lib/orders.ts";

const MAX_HOLD = 30;

interface Held {
  w: World;
  o: OrderBody;
  expiresAt: number;
}

async function heldOrder(t: TestContext, quantity = 3, ttQuantity = 5): Promise<Held | null> {
  const w = await world({ tt: { quantity: ttQuantity } });
  const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity }]);
  const expiresAt = Date.parse(o.order.expires_at ?? "");
  const hold = (expiresAt - Date.parse(o.order.created_at)) / 1000;
  assert.ok(Number.isFinite(hold), `order has no usable expires_at: ${String(o.order.expires_at)}`);
  if (hold > MAX_HOLD) {
    t.skip(`ORDER_HOLD_SECONDS is ${Math.round(hold)}s; start the stack with ORDER_HOLD_SECONDS<=${MAX_HOLD} (e.g. 5) to run expiry tests`);
    return null;
  }
  return { w, o, expiresAt };
}

async function until(ms: number): Promise<void> {
  const wait = ms - Date.now();
  if (wait > 0) await sleep(wait);
}

describe("order expiry", { concurrency: true }, () => {
  test("C-352 C-353 an unpaid order past expires_at becomes expired and its units are released", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    assert.equal(await remaining(h.w), 2);
    await until(h.expiresAt + 1000);
    const read = await getOrder(h.w.buyer.token, h.o.order.id);
    assert.equal(read.order.status, "expired");
    assert.equal(await remaining(h.w), 5);
    assert.equal((await entriesFor(h.w, h.o.order.id)).length, 0);
  });

  test("C-353 C-352 released units can be bought again after expiry without any read of the expired order", async (t) => {
    const h = await heldOrder(t, 5, 5);
    if (!h) return;
    await until(h.expiresAt + 1500);
    const res = await api<OrderBody>("POST", `/api/events/${h.w.event.id}/orders`, {
      token: h.w.owner.token,
      idem: `after-expiry-${h.o.order.id}`,
      body: { items: [{ ticket_type_id: h.w.tt.id, quantity: 5 }] },
    });
    assert.equal(res.status, 201, `${res.req} -> ${res.status} ${res.text}`);
  });

  test("C-353 C-273 remaining counts the units back once expires_at has passed, without any read of the order", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    await until(h.expiresAt + 1000);
    assert.equal(await remaining(h.w), 5);
  });

  test("C-353 C-273 a public read of the event after expires_at shows the released units", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    await until(h.expiresAt + 1000);
    const pub = await api<{ ticket_types: { id: string; remaining: number }[] }>("GET", `/api/events/${h.w.event.id}`);
    assert.equal(pub.status, 200, `${pub.req} -> ${pub.status}`);
    assert.equal(pub.body.ticket_types.find((x) => x.id === h.w.tt.id)?.remaining, 5);
  });

  test("C-352 the expired status is reached without the buyer reading the order", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    await until(h.expiresAt);
    await eventually("order to show expired in the org's order list", async () => {
      const list = await api<{ items: { id: string; status: string }[] }>("GET", `/api/orgs/${h.w.org.id}/orders`, { token: h.w.owner.token });
      return list.body.items.find((o) => o.id === h.o.order.id)?.status === "expired";
    }, 10_000);
  });

  test("C-322 the units stay held until expires_at", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    const mid = h.expiresAt - (h.expiresAt - Date.parse(h.o.order.created_at)) / 2;
    await until(mid);
    if (Date.now() < h.expiresAt - 300) {
      assert.equal(await remaining(h.w), 2, "units still held before expires_at");
      assert.equal((await getOrder(h.w.buyer.token, h.o.order.id)).order.status, "pending");
    }
  });

  test("C-354 paying after expires_at is 409 invalid_order_state and charges nothing", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    await until(h.expiresAt + 50);
    expectError(await payReq(h.w.buyer.token, h.o.order.id), 409, "invalid_order_state");
    assert.equal((await entriesFor(h.w, h.o.order.id)).length, 0);
    assert.equal((await getOrder(h.w.buyer.token, h.o.order.id)).tickets.length, 0);
  });

  test("C-354 a declined card after expires_at is still 409 invalid_order_state", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    await until(h.expiresAt + 50);
    expectError(await payReq(h.w.buyer.token, h.o.order.id, "4000000000000002"), 409, "invalid_order_state");
  });

  test("C-355 cancelling after expires_at is 409 invalid_order_state", async (t) => {
    const h = await heldOrder(t);
    if (!h) return;
    await until(h.expiresAt + 50);
    expectError(await cancelReq(h.w.buyer.token, h.o.order.id), 409, "invalid_order_state");
    assert.equal(await remaining(h.w), 5);
  });
});
