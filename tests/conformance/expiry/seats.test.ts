import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { eventually, expectOk, sleep } from "../lib/http.ts";
import { payReq, register } from "../lib/fixtures.ts";
import type { Order, OrderBody } from "../lib/fixtures.ts";
import { join, ordersFor } from "../lib/money.ts";
import { assertStatuses, labels, seatOrder, seatOrderReq, seatedType, seatedWorld, statuses } from "../lib/seats.ts";
import type { Seated } from "../lib/seats.ts";

const MAX_HOLD = 30;

async function held(t: TestContext, seats: string[], pick: string[]): Promise<{ w: Seated; o: OrderBody; expiresAt: number } | null> {
  const w = await seatedWorld(seats);
  const o = await seatOrder(w.buyer.token, w.event.id, w.seated.id, pick);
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

describe("seat expiry", { concurrency: true }, () => {
  test("C-804 C-795 C-800 seats of an expired order are available again, remaining counts them and they can be bought", async (t) => {
    const h = await held(t, labels(3), ["S1", "S2"]);
    if (!h) return;
    await assertStatuses(h.w.event.id, h.w.seated.id, { S1: "held", S2: "held", S3: "available" }, "while pending");
    await until(h.expiresAt + 1000);
    await assertStatuses(h.w.event.id, h.w.seated.id, { S1: "available", S2: "available", S3: "available" }, "after expiry, without reading the order");
    assert.equal((await seatedType(h.w.owner.token, h.w.org.id, h.w.event.id, h.w.seated.id)).remaining, 3);
    const other = await register();
    const again = expectOk(await seatOrderReq(other.token, h.w.event.id, [{ ticket_type_id: h.w.seated.id, seats: ["S1", "S2"] }]), 201);
    assert.equal(again.order.status, "pending");
  });

  test("C-822 C-806 C-804 a seat freed by expiry goes to the first person in line as a pending one-seat order", async (t) => {
    const h = await held(t, ["A1", "A2"], ["A1", "A2"]);
    if (!h) return;
    const [first, second] = [await register(), await register()];
    expectOk(await join(first.token, h.w.event.id, h.w.seated.id), 201);
    expectOk(await join(second.token, h.w.event.id, h.w.seated.id), 201);
    await until(h.expiresAt + 1000);
    const promoted = await eventually(
      "two promoted orders",
      async () => {
        const [a, b] = [(await ordersFor(first.token, h.w.event.id))[0], (await ordersFor(second.token, h.w.event.id))[0]];
        return a && b ? ([a, b] as [Order, Order]) : null;
      },
      10_000,
    );
    for (const o of promoted) {
      assert.equal(o.status, "pending");
      assert.equal(o.items.length, 1);
      assert.equal(o.items[0]?.quantity, 1);
    }
    const s = await statuses(h.w.event.id, h.w.seated.id);
    assert.deepEqual([s.A1, s.A2], ["held", "held"], "both freed seats are held for the waitlist");
    const paid = await Promise.all([payReq(first.token, promoted[0].id), payReq(second.token, promoted[1].id)]);
    const seats = paid.map((p) => expectOk(p).tickets.map((x) => x.seat)).flat().sort();
    assert.deepEqual(seats, ["A1", "A2"], "each waiter got one distinct seat");
  });
});
