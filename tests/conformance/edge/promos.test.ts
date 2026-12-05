import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import { createTicketType, payReq, register } from "../lib/fixtures.ts";
import { createPromo, promoOrderReq, promoWorld, readPromo, redemptions } from "../lib/promos.ts";

describe("promo code edges (Addendum B)", { concurrency: true }, () => {
  test("C-280 C-734 cancelling the event cancels a pending order with a code and releases its redemption; a paid one keeps its redemption", async () => {
    const w = await promoWorld({ max_redemptions: 5 });
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    const pending = expectOk(await promoOrderReq(w.buyer.token, w.event.id, items, w.promo.code), 201);
    const payer = await register();
    const paid = expectOk(await promoOrderReq(payer.token, w.event.id, items, w.promo.code), 201);
    expectOk(await payReq(payer.token, paid.order.id));
    assert.equal(await redemptions(w), 2);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    const after = expectOk(await api<{ order: { status: string } }>("GET", `/api/orders/${pending.order.id}`, { token: w.buyer.token }));
    assert.equal(after.order.status, "cancelled");
    assert.equal(await redemptions(w), 1, "the pending order's redemption is released; the refunded paid order's is kept");
  });

  test("C-731 C-717 a code that discounts nothing because its ticket type is free still counts one redemption, and the order is free", async () => {
    const w = await promoWorld();
    const free = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 0, quantity: 10 });
    const p = await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [free.id], discount_type: "amount", discount_value: 500, max_redemptions: 1 });
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: free.id, quantity: 2 }], p.code), 201);
    assert.equal(o.order.discount_cents, 0);
    assert.equal(o.order.total_cents, 0);
    assert.equal(o.order.status, "paid");
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, p.id)).redemptions, 1);
    const other = await register();
    expectError(await promoOrderReq(other.token, w.event.id, [{ ticket_type_id: free.id, quantity: 1 }], p.code), 409, "promo_code_exhausted");
  });

  test("C-725 C-760 C-707 a code for one type on an order of that type and another discounts only its type; an empty ticket_type_ids list covers both", async () => {
    const w = await promoWorld();
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 5000, quantity: 10 });
    const only = await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [vip.id], discount_type: "amount", discount_value: 1000 });
    const all = await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [], discount_type: "amount", discount_value: 1000 });
    const lines = [
      { ticket_type_id: w.tt.id, quantity: 1 },
      { ticket_type_id: vip.id, quantity: 1 },
    ];
    const a = expectOk(await promoOrderReq(w.buyer.token, w.event.id, lines, only.code), 201);
    assert.equal(a.order.discount_cents, 1000, "only the VIP ticket is discounted");
    const b = expectOk(await promoOrderReq(w.staff.token, w.event.id, lines, all.code), 201);
    assert.equal(b.order.discount_cents, 2000, "both tickets are discounted");
    expectError(await promoOrderReq(w.owner.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], only.code), 400, "invalid_promo_code");
  });
});
