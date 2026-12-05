import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { expectError, expectOk, sleep } from "../lib/http.ts";
import { payReq, register } from "../lib/fixtures.ts";
import type { OrderBody } from "../lib/fixtures.ts";
import { getOrder } from "../lib/orders.ts";
import { promoOrderReq, promoWorld, redemptions } from "../lib/promos.ts";
import type { PromoWorld } from "../lib/promos.ts";

const MAX_HOLD = 30;

interface Held {
  w: PromoWorld;
  o: OrderBody;
  expiresAt: number;
}

async function heldWithCode(t: TestContext, promo: Record<string, unknown> = {}): Promise<Held | null> {
  const w = await promoWorld(promo);
  const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], w.promo.code), 201);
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

describe("promo redemptions and order expiry", { concurrency: true }, () => {
  test("C-733 C-734 C-735 an expired order releases its redemption: the count goes down by one and the user can use the code again", async (t) => {
    const h = await heldWithCode(t);
    if (!h) return;
    assert.equal(await redemptions(h.w), 1);
    await until(h.expiresAt + 1000);
    assert.equal((await getOrder(h.w.buyer.token, h.o.order.id)).order.status, "expired");
    assert.equal(await redemptions(h.w), 0);
    const again = expectOk(await promoOrderReq(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }], h.w.promo.code), 201);
    assert.equal(again.order.promo_code, h.w.promo.code);
    assert.equal(await redemptions(h.w), 1);
    expectOk(await payReq(h.w.buyer.token, again.order.id));
  });

  test("C-733 C-734 C-727 an expired order frees an exhausted code for another user, without any read of the expired order", async (t) => {
    const h = await heldWithCode(t, { max_redemptions: 1 });
    if (!h) return;
    const other = await register();
    expectError(await promoOrderReq(other.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }], h.w.promo.code), 409, "promo_code_exhausted");
    await until(h.expiresAt + 1500);
    const won = expectOk(await promoOrderReq(other.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }], h.w.promo.code), 201);
    expectOk(await payReq(other.token, won.order.id));
    assert.equal(await redemptions(h.w), 1);
  });

  test("C-735 C-729 paying after expiry is refused and the released code stays released", async (t) => {
    const h = await heldWithCode(t);
    if (!h) return;
    await until(h.expiresAt + 1000);
    expectError(await payReq(h.w.buyer.token, h.o.order.id), 409, "invalid_order_state");
    assert.equal(await redemptions(h.w), 0);
  });

  test("C-733 C-736 a paid order never expires, so its redemption is kept after the hold has passed", async (t) => {
    const h = await heldWithCode(t);
    if (!h) return;
    expectOk(await payReq(h.w.buyer.token, h.o.order.id));
    await until(h.expiresAt + 1000);
    assert.equal(await redemptions(h.w), 1);
    expectError(await promoOrderReq(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }], h.w.promo.code), 409, "promo_code_already_used");
  });
});
