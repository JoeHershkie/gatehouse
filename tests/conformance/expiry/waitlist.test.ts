import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { eventually, expectError, expectOk, sleep } from "../lib/http.ts";
import { orderReq, register, ticketType } from "../lib/fixtures.ts";
import type { Order } from "../lib/fixtures.ts";
import { myPosition, ordersFor, soldOutWorld } from "../lib/money.ts";

const MAX_HOLD_MS = 30_000;

function holdMs(o: Order): number {
  return Date.parse(o.expires_at ?? "") - Date.parse(o.created_at);
}

function skipMessage(hold: number): string {
  return `ORDER_HOLD_SECONDS is ${Math.round(hold / 1000)} s: start the stack with ORDER_HOLD_SECONDS at most 30 to run waitlist expiry tests`;
}

describe("waitlist promotion on expiry", () => {
  test("C-413 C-416 C-421 an expired order promotes the first in line, and an expired promotion promotes the next", async (t) => {
    const w = await soldOutWorld(1, 2);
    const hold = holdMs(w.holder.order);
    if (hold > MAX_HOLD_MS) {
      t.skip(skipMessage(hold));
      return;
    }
    const [a, b] = w.waiters;
    assert.ok(a && b);
    await sleep(Math.max(0, Date.parse(w.holder.order.expires_at ?? "") - Date.now()));
    const pa = await eventually("first waiter promoted after the hold expired", async () => (await ordersFor(a.token, w.event.id))[0], hold + 15_000, 500);
    assert.equal(pa.status, "pending");
    assert.deepEqual(pa.items.map((i) => [i.ticket_type_id, i.quantity]), [[w.tt.id, 1]]);
    assert.ok(Math.abs(holdMs(pa) - hold) <= 2000, `promoted hold ${holdMs(pa)} vs ${hold}`);
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
    assert.equal(expectOk(await myPosition(b.token, w.event.id, w.tt.id)).position, 1);

    await sleep(Math.max(0, Date.parse(pa.expires_at ?? "") - Date.now()));
    const pb = await eventually("second waiter promoted after the promoted order expired", async () => (await ordersFor(b.token, w.event.id))[0], hold + 15_000, 500);
    assert.equal(pb.status, "pending");
    expectError(await myPosition(b.token, w.event.id, w.tt.id), 404, "not_found");
    const expiredA = (await ordersFor(a.token, w.event.id))[0];
    assert.equal(expiredA?.status, "expired");
  });

  test("C-413 C-423 an expired order with nobody waiting returns its units to public sale", async (t) => {
    const w = await soldOutWorld(2, 0);
    const hold = holdMs(w.holder.order);
    if (hold > MAX_HOLD_MS) {
      t.skip(skipMessage(hold));
      return;
    }
    await sleep(Math.max(0, Date.parse(w.holder.order.expires_at ?? "") - Date.now()));
    await eventually("units released after expiry", async () => (await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining === 2, 15_000, 500);
    const late = await register();
    expectOk(await orderReq(late.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]), 201);
  });
});
