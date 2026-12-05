import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectError, expectOk, sleep } from "../../lib/http.ts";
import type { Res } from "../../lib/http.ts";
import { CARD_DECLINED, key, payReq, register, ticketType } from "../../lib/fixtures.ts";
import type { Order, OrderBody } from "../../lib/fixtures.ts";
import { cancelReq } from "../../lib/orders.ts";
import { join, ordersFor } from "../../lib/money.ts";
import { createPromo, readPromo } from "../../lib/promos.ts";
import { assertStatuses, labels, seatedType, seatedWorld } from "../../lib/seats.ts";
import type { Seated, SeatLine } from "../../lib/seats.ts";

const MAX_HOLD = 30;

function post(token: string, eventId: string, body: unknown, idem: string = key()): Promise<Res<OrderBody>> {
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem, body });
}

function holdOf(t: TestContext, o: Order): number | null {
  const expiresAt = Date.parse(o.expires_at ?? "");
  const hold = (expiresAt - Date.parse(o.created_at)) / 1000;
  assert.ok(Number.isFinite(hold), `order has no usable expires_at: ${String(o.expires_at)}`);
  if (hold > MAX_HOLD) {
    t.skip(`ORDER_HOLD_SECONDS is ${Math.round(hold)}s; start the stack with ORDER_HOLD_SECONDS<=${MAX_HOLD} (e.g. 5) to run expiry tests`);
    return null;
  }
  return expiresAt;
}

async function until(ms: number): Promise<void> {
  const wait = ms - Date.now();
  if (wait > 0) await sleep(wait);
}

interface Mixed {
  w: Seated;
  code: string;
  promoId: string;
  lines: SeatLine[];
}

async function mixedWorld(): Promise<Mixed> {
  const w = await seatedWorld(labels(2, "H"), { price_cents: 3000 }, { tt: { quantity: 2, price_cents: 1000 } });
  const p = await createPromo(w.owner.token, w.org.id, w.event.id, { max_redemptions: 1, discount_type: "percent", discount_value: 10 });
  return {
    w,
    code: p.code,
    promoId: p.id,
    lines: [
      { ticket_type_id: w.tt.id, quantity: 2 },
      { ticket_type_id: w.seated.id, seats: ["H1", "H2"] },
    ],
  };
}

describe("expired holds (edge)", { concurrency: true }, () => {
  test("C-353 C-804 C-733 C-735 an expired order frees its units, its seats and its promo redemption together, and another buyer takes all three", async (t) => {
    const m = await mixedWorld();
    const { w } = m;
    const held = expectOk(await post(w.buyer.token, w.event.id, { items: m.lines, promo_code: m.code }), 201);
    const expiresAt = holdOf(t, held.order);
    if (expiresAt === null) return;
    const rival = await register();
    expectError(await post(rival.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }), 409, "sold_out");
    expectError(await post(rival.token, w.event.id, { items: [{ ticket_type_id: w.seated.id, seats: ["H2"] }] }), 409, "seat_unavailable");
    expectError(await post(rival.token, w.event.id, { items: [{ ticket_type_id: w.seated.id, seats: ["H1"] }], promo_code: m.code }), 409, "promo_code_exhausted");
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, m.promoId)).redemptions, 1);
    await until(expiresAt + 1500);
    const taken = expectOk(await post(rival.token, w.event.id, { items: m.lines, promo_code: m.code.toLowerCase() }), 201);
    assert.equal(taken.order.status, "pending");
    assert.equal(taken.order.discount_cents, 800, "10% off 2 × 1000 and 2 × 3000");
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, m.promoId)).redemptions, 1, "one redemption: the expired one was released, the new one counts");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
    await assertStatuses(w.event.id, w.seated.id, { H1: "held", H2: "held" }, "the new order holds the freed seats");
  });

  test("C-332 C-334 C-353 replaying an expired order's key returns the original 201 and holds nothing again", async (t) => {
    const m = await mixedWorld();
    const { w } = m;
    const idem = key();
    const body = { items: m.lines, promo_code: m.code };
    const first = expectOk(await post(w.buyer.token, w.event.id, body, idem), 201);
    const expiresAt = holdOf(t, first.order);
    if (expiresAt === null) return;
    await until(expiresAt + 1500);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 2, "released after expiry");
    const replay = await post(w.buyer.token, w.event.id, body, idem);
    expectOk(replay, 201);
    assert.equal(replay.body.order.id, first.order.id, "the replay is the original order");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 2, "the replay holds no units");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 2, "the replay holds no seats");
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, m.promoId)).redemptions, 0, "the replay redeems nothing");
    expectError(await payReq(w.buyer.token, first.order.id), 409, "invalid_order_state");
  });

  test("C-341 C-342 C-352 C-354 a declined card leaves the order pending, it still expires on time, and the good card is then 409", async (t) => {
    const m = await mixedWorld();
    const { w } = m;
    const held = expectOk(await post(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }), 201);
    const expiresAt = holdOf(t, held.order);
    if (expiresAt === null) return;
    expectError(await payReq(w.buyer.token, held.order.id, CARD_DECLINED), 402, "payment_declined");
    const mid = expectOk(await api<OrderBody>("GET", `/api/orders/${held.order.id}`, { token: w.buyer.token }));
    assert.equal(mid.order.status, "pending");
    assert.equal(mid.order.expires_at, held.order.expires_at, "a declined payment does not extend the hold");
    await until(expiresAt + 1000);
    expectError(await payReq(w.buyer.token, held.order.id), 409, "invalid_order_state");
    const after = expectOk(await api<OrderBody>("GET", `/api/orders/${held.order.id}`, { token: w.buyer.token }));
    assert.equal(after.order.status, "expired");
    assert.deepEqual(after.tickets, []);
  });

  test("C-355 C-357 C-805 cancelling an expired seated order is 409 and its seats stay available", async (t) => {
    const m = await mixedWorld();
    const { w } = m;
    const held = expectOk(await post(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.seated.id, seats: ["h1"] }] }), 201);
    const expiresAt = holdOf(t, held.order);
    if (expiresAt === null) return;
    await until(expiresAt + 1000);
    expectError(await cancelReq(w.buyer.token, held.order.id), 409, "invalid_order_state");
    await assertStatuses(w.event.id, w.seated.id, { H1: "available", H2: "available" }, "after the refused cancel");
  });

  test("C-413 C-420 C-423 an expired order of 3 units with 2 people waiting promotes each of them once and puts the third unit back on sale", async (t) => {
    const m = await mixedWorld();
    const { w } = m;
    const extra = await api<{ ticket_type: { id: string } }>("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types`, {
      token: w.owner.token,
      body: { name: "Three", price_cents: 500, quantity: 3 },
    });
    const ttId = expectOk(extra, 201).ticket_type.id;
    const held = expectOk(await post(w.buyer.token, w.event.id, { items: [{ ticket_type_id: ttId, quantity: 3 }] }), 201);
    const expiresAt = holdOf(t, held.order);
    if (expiresAt === null) return;
    const waiters = [await register(), await register()];
    for (const a of waiters) expectOk(await join(a.token, w.event.id, ttId), 201);
    await until(expiresAt + 1000);
    const promoted = await eventually(
      "both waiters promoted",
      async () => {
        const got = await Promise.all(waiters.map(async (a) => (await ordersFor(a.token, w.event.id))[0]));
        return got.every(Boolean) ? (got as Order[]) : null;
      },
      10_000,
    );
    for (const o of promoted) {
      assert.equal(o.status, "pending");
      assert.deepEqual(o.items.map((i) => [i.ticket_type_id, i.quantity]), [[ttId, 1]], "one ticket each");
    }
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, ttId)).remaining, 1, "the third unit is back on public sale");
    for (const a of waiters) expectError(await api("GET", `/api/events/${w.event.id}/ticket-types/${ttId}/waitlist/me`, { token: a.token }), 404, "not_found");
  });
});
