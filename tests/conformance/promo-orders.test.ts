import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { eventually, expectError, expectOk } from "./lib/http.ts";
import { createEvent, createTicketType, futureIso, key, payReq, publish, refundReq, register, world } from "./lib/fixtures.ts";
import type { OrderBody, OrderItem } from "./lib/fixtures.ts";
import { cancelOrder, join, ordersFor } from "./lib/money.ts";
import { createPromo, freshCode, patchPromoReq, promoOrderReq, promoWorld, readPromo, redemptions } from "./lib/promos.ts";
import type { PromoWorld } from "./lib/promos.ts";

function one(w: PromoWorld, quantity = 1): OrderItem[] {
  return [{ ticket_type_id: w.tt.id, quantity }];
}

async function pay(token: string, o: OrderBody): Promise<OrderBody> {
  if (o.order.status === "paid") return o;
  return expectOk(await payReq(token, o.order.id));
}

describe("ordering with a promo code", () => {
  test("C-717 C-718 an order with a valid promo_code is 201, names the code in upper case and carries the discount", async () => {
    const w = await promoWorld({ discount_type: "percent", discount_value: 25 });
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w, 2), w.promo.code), 201);
    assert.equal(o.order.promo_code, w.promo.code);
    assert.equal(o.order.discount_cents, 1000);
    assert.equal(o.order.subtotal_cents, 4000);
    assert.equal(o.order.total_cents, 3000);
  });

  test("C-717 C-718 promo_code is optional: omitted or null means no code and no discount", async () => {
    const w = await promoWorld();
    for (const promo of [undefined, null]) {
      const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), promo), 201);
      assert.equal(o.order.promo_code, null);
      assert.equal(o.order.discount_cents, 0);
      assert.equal(o.order.total_cents, 2000);
      await pay(w.buyer.token, o);
    }
    assert.equal(await redemptions(w), 0);
  });

  test("C-696 C-697 C-717 a code is matched without regard to case", async () => {
    const w = await promoWorld({ code: `mix-${freshCode().slice(5)}` });
    const typed = w.promo.code.toLowerCase().replace(/^m/, "M");
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), typed), 201);
    assert.equal(o.order.promo_code, w.promo.code);
    assert.equal(o.order.promo_code, w.promo.code.toUpperCase());
    assert.ok((o.order.discount_cents ?? 0) > 0);
  });

  test("C-719 one code per order: a list of codes, a number or an object is 400 validation_error", async () => {
    const w = await promoWorld();
    const second = await createPromo(w.owner.token, w.org.id, w.event.id);
    for (const promo of [[w.promo.code, second.code], [w.promo.code], 1234, { code: w.promo.code }, true]) {
      expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), promo), 400, "validation_error");
    }
    assert.equal(await redemptions(w), 0);
  });

  test("C-720 C-721 C-867 a code that does not exist for this event is 400 invalid_promo_code, including another event's code", async () => {
    const w = await promoWorld();
    const other = await createEvent(w.owner.token, w.org.id);
    await createTicketType(w.owner.token, w.org.id, other.id);
    const otherPromo = await createPromo(w.owner.token, w.org.id, other.id);
    for (const promo of [freshCode(), otherPromo.code, "x", "NOT A CODE!", "A".repeat(500)]) {
      expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), promo), 400, "invalid_promo_code");
    }
    assert.equal((await ordersFor(w.buyer.token, w.event.id)).length, 0);
  });

  test("C-720 C-722 C-867 an inactive code is 400 invalid_promo_code", async () => {
    const w = await promoWorld({ active: false });
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 400, "invalid_promo_code");
    assert.equal(await redemptions(w), 0);
  });

  test("C-709 C-720 C-723 C-867 a code before its starts_at or after its ends_at is 400 invalid_promo_code; inside the window it works", async () => {
    const w = await world({ tt: { price_cents: 2000 } });
    const early = await createPromo(w.owner.token, w.org.id, w.event.id, { starts_at: futureIso(3_600_000) });
    const late = await createPromo(w.owner.token, w.org.id, w.event.id, { starts_at: futureIso(-7_200_000), ends_at: futureIso(-3_600_000) });
    const open = await createPromo(w.owner.token, w.org.id, w.event.id, { starts_at: futureIso(-3_600_000), ends_at: futureIso(3_600_000) });
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    expectError(await promoOrderReq(w.buyer.token, w.event.id, items, early.code), 400, "invalid_promo_code");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, items, late.code), 400, "invalid_promo_code");
    const ok = expectOk(await promoOrderReq(w.buyer.token, w.event.id, items, open.code), 201);
    assert.equal(ok.order.promo_code, open.code);
  });

  test("C-709 C-723 ends_at moved into the past by PATCH closes the code", async () => {
    const w = await promoWorld({ starts_at: futureIso(-7_200_000) });
    expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { ends_at: futureIso(-60_000) }));
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 400, "invalid_promo_code");
  });

  test("C-706 C-720 C-724 C-867 a code limited to other ticket types is 400 invalid_promo_code for an order without them", async () => {
    const w = await world({ tt: { price_cents: 2000 } });
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 9000, quantity: 10 });
    const promo = await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [vip.id] });
    expectError(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], promo.code), 400, "invalid_promo_code");
    const ok = expectOk(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: vip.id, quantity: 1 }], promo.code), 201);
    assert.equal(ok.order.discount_cents, 900);
  });

  test("C-706 C-707 a limited code discounts only its ticket types in a mixed order; an unlimited one discounts every type", async () => {
    const w = await world({ tt: { price_cents: 2000 } });
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 9000, quantity: 10 });
    const limited = await createPromo(w.owner.token, w.org.id, w.event.id, { discount_type: "percent", discount_value: 10, ticket_type_ids: [vip.id] });
    const every = await createPromo(w.owner.token, w.org.id, w.event.id, { discount_type: "percent", discount_value: 10 });
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }, { ticket_type_id: vip.id, quantity: 1 }];
    const a = expectOk(await promoOrderReq(w.buyer.token, w.event.id, items, limited.code), 201);
    assert.equal(a.order.discount_cents, 900);
    assert.equal(a.order.total_cents, 10100);
    const other = await register();
    const b = expectOk(await promoOrderReq(other.token, w.event.id, items, every.code), 201);
    assert.equal(b.order.discount_cents, 1100);
    assert.equal(b.order.total_cents, 9900);
  });

  test("C-725 C-726 C-867 the four invalid cases share one status, code and message", async () => {
    const w = await world({ tt: { price_cents: 2000 } });
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 10 });
    const inactive = await createPromo(w.owner.token, w.org.id, w.event.id, { active: false });
    const closed = await createPromo(w.owner.token, w.org.id, w.event.id, { starts_at: futureIso(-7_200_000), ends_at: futureIso(-3_600_000) });
    const notYet = await createPromo(w.owner.token, w.org.id, w.event.id, { starts_at: futureIso(3_600_000) });
    const elsewhere = await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [vip.id] });
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    const res = await Promise.all([freshCode(), inactive.code, closed.code, notYet.code, elsewhere.code].map((c) => promoOrderReq(w.buyer.token, w.event.id, items, c)));
    for (const r of res) expectError(r, 400, "invalid_promo_code");
    const messages = new Set(res.map((r) => r.err?.message));
    assert.equal(messages.size, 1, `the invalid_promo_code messages differ: ${[...messages].join(" | ")}`);
  });

  test("C-727 C-869 a code that has reached max_redemptions is 409 promo_code_exhausted", async () => {
    const w = await promoWorld({ max_redemptions: 2 });
    for (let i = 0; i < 2; i++) {
      const b = await register();
      await pay(b.token, expectOk(await promoOrderReq(b.token, w.event.id, one(w), w.promo.code), 201));
    }
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 409, "promo_code_exhausted");
    assert.equal(await redemptions(w), 2);
    assert.equal((await ordersFor(w.buyer.token, w.event.id)).length, 0);
  });

  test("C-727 C-704 max_redemptions 1: the first order takes it, the next user is 409 promo_code_exhausted while it is pending", async () => {
    const w = await promoWorld({ max_redemptions: 1 });
    const first = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
    const other = await register();
    expectError(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code), 409, "promo_code_exhausted");
    await pay(w.buyer.token, first);
  });

  test("C-727 C-715 raising max_redemptions makes an exhausted code usable again", async () => {
    const w = await promoWorld({ max_redemptions: 1 });
    await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201));
    const other = await register();
    expectError(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code), 409, "promo_code_exhausted");
    expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { max_redemptions: 2 }));
    expectOk(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code), 201);
  });

  test("C-728 C-729 C-870 a second order by the same user with the same code is 409 promo_code_already_used while the first is pending", async () => {
    const w = await promoWorld();
    const first = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 409, "promo_code_already_used");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code.toLowerCase()), 409, "promo_code_already_used");
    assert.equal(await redemptions(w), 1);
    await pay(w.buyer.token, first);
  });

  test("C-728 C-730 C-870 a second order by the same user with the same code is 409 promo_code_already_used after the first was paid", async () => {
    const w = await promoWorld();
    await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201));
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 409, "promo_code_already_used");
    assert.equal(await redemptions(w), 1);
    const plain = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), undefined), 201);
    assert.equal(plain.order.promo_code, null);
    await pay(w.buyer.token, plain);
  });

  test("C-728 C-729 a user who used one code can still use another code of the event, and other users can use the first", async () => {
    const w = await promoWorld();
    const second = await createPromo(w.owner.token, w.org.id, w.event.id);
    await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201));
    await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), second.code), 201));
    const other = await register();
    await pay(other.token, expectOk(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code), 201));
    assert.equal(await redemptions(w), 2);
  });

  test("C-729 C-727 a user who already used an exhausted code gets promo_code_already_used, not promo_code_exhausted", async () => {
    const w = await promoWorld({ max_redemptions: 1 });
    await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201));
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 409, "promo_code_already_used");
  });

  test("C-731 an order with a code counts one redemption however many tickets and lines it has", async () => {
    const w = await promoWorld();
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 5000, quantity: 10 });
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 4 }, { ticket_type_id: vip.id, quantity: 3 }], w.promo.code), 201);
    assert.equal(await redemptions(w), 1);
    const paid = await pay(w.buyer.token, o);
    assert.equal(paid.tickets.length, 7);
    assert.equal(await redemptions(w), 1);
  });

  test("C-732 the redemption counts from the moment the order is created, before payment", async () => {
    const w = await promoWorld({ max_redemptions: 5 });
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
    assert.equal(o.order.status, "pending");
    assert.equal(await redemptions(w), 1);
    await pay(w.buyer.token, o);
    assert.equal(await redemptions(w), 1);
  });

  test("C-733 C-734 C-735 cancelling a pending order releases its redemption: the count goes down and the user can use the code again", async () => {
    const w = await promoWorld({ max_redemptions: 1 });
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
    assert.equal(await redemptions(w), 1);
    expectOk(await cancelOrder(w.buyer.token, o.order.id));
    assert.equal(await redemptions(w), 0);
    const again = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
    assert.equal(again.order.promo_code, w.promo.code);
    assert.equal(await redemptions(w), 1);
    await pay(w.buyer.token, again);
  });

  test("C-733 C-734 a cancelled pending order frees an exhausted code for another user", async () => {
    const w = await promoWorld({ max_redemptions: 1 });
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
    const other = await register();
    expectError(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code), 409, "promo_code_exhausted");
    expectOk(await cancelOrder(w.buyer.token, o.order.id));
    await pay(other.token, expectOk(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code), 201));
  });

  test("C-736 C-730 refunds never release a redemption: the count stays and the user still cannot reuse the code", async () => {
    const w = await promoWorld({ max_redemptions: 1 });
    const paid = await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w, 2), w.promo.code), 201));
    expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, paid.tickets.map((t) => t.id)), 201);
    assert.equal(await redemptions(w), 1);
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 409, "promo_code_already_used");
    const other = await register();
    expectError(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code), 409, "promo_code_exhausted");
  });

  test("C-736 a partial refund does not release the redemption either", async () => {
    const w = await promoWorld();
    const paid = await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w, 2), w.promo.code), 201));
    const t0 = paid.tickets[0];
    assert.ok(t0);
    expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, [t0.id]), 201);
    assert.equal(await redemptions(w), 1);
  });

  test("C-867 C-720 400 invalid_promo_code comes before the 409 a sold-out ticket type would give", async () => {
    const w = await promoWorld({}, { tt: { quantity: 1 } });
    const holder = await register();
    await pay(holder.token, expectOk(await promoOrderReq(holder.token, w.event.id, one(w), undefined), 201));
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), freshCode()), 400, "invalid_promo_code");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 409, "sold_out");
    assert.equal(await redemptions(w), 0);
  });

  test("C-732 C-727 an order refused for another reason does not count a redemption", async () => {
    const w = await promoWorld({ max_redemptions: 1 }, { tt: { quantity: 2, max_per_order: 2 } });
    const r = await promoOrderReq(w.buyer.token, w.event.id, one(w, 3), w.promo.code);
    assert.ok(r.status >= 400 && r.status < 500, `${r.req} -> ${r.status}`);
    assert.equal(await redemptions(w), 0);
    await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201));
  });
});

describe("promo codes and idempotency", () => {
  test("C-739 C-742 a replay with the same key and code returns the same order and does not count another redemption", async () => {
    const w = await promoWorld();
    const k = key();
    const a = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code, k), 201);
    const b = await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code, k);
    assert.ok(b.status === 200 || b.status === 201, `replay ${b.req} -> ${b.status} ${b.text}`);
    assert.equal(b.body.order.id, a.order.id);
    assert.equal(b.body.order.discount_cents, a.order.discount_cents);
    assert.equal(b.body.order.total_cents, a.order.total_cents);
    assert.equal(await redemptions(w), 1);
    await pay(w.buyer.token, a);
    const c = await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code, k);
    assert.equal(c.body.order.id, a.order.id);
    assert.equal(await redemptions(w), 1);
  });

  test("C-739 C-740 C-741 the same key with a different code, or with a code where there was none, is 409 idempotency_conflict", async () => {
    const w = await promoWorld();
    const second = await createPromo(w.owner.token, w.org.id, w.event.id);
    const k1 = key();
    const a = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code, k1), 201);
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), second.code, k1), 409, "idempotency_conflict");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w), undefined, k1), 409, "idempotency_conflict");
    const k2 = key();
    const other = await register();
    const b = expectOk(await promoOrderReq(other.token, w.event.id, one(w), undefined, k2), 201);
    expectError(await promoOrderReq(other.token, w.event.id, one(w), w.promo.code, k2), 409, "idempotency_conflict");
    assert.equal(await redemptions(w), 1);
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, second.id)).redemptions, 0);
    await pay(w.buyer.token, a);
    await pay(other.token, b);
  });
});

describe("promo codes and the waitlist", () => {
  test("C-743 a waitlist promotion never uses a promo code, even when the freed order had one", async () => {
    const w = await promoWorld({ discount_type: "percent", discount_value: 50 }, { tt: { quantity: 1 } });
    const held = expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
    const waiter = await register();
    expectOk(await join(waiter.token, w.event.id, w.tt.id), 201);
    expectOk(await cancelOrder(w.buyer.token, held.order.id));
    const o = await eventually("the waiter's promoted order", async () => (await ordersFor(waiter.token, w.event.id))[0]);
    assert.equal(o.promo_code, null);
    assert.equal(o.discount_cents, 0);
    assert.equal(o.total_cents, 2000);
    assert.equal(await redemptions(w), 0);
  });

  test("C-743 C-736 a promotion after a refund of a discounted order is full price and counts no redemption", async () => {
    const w = await promoWorld({ discount_type: "amount", discount_value: 500 }, { tt: { quantity: 1 } });
    const paid = await pay(w.buyer.token, expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201));
    const waiter = await register();
    expectOk(await join(waiter.token, w.event.id, w.tt.id), 201);
    expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, paid.tickets.map((t) => t.id)), 201);
    const o = await eventually("the waiter's promoted order", async () => (await ordersFor(waiter.token, w.event.id))[0]);
    assert.equal(o.promo_code, null);
    assert.equal(o.discount_cents, 0);
    assert.equal(o.total_cents, 2000);
    assert.equal(await redemptions(w), 1);
  });
});

describe("promo codes on unpublished events", () => {
  test("C-717 an order on a draft event is refused the same with or without a code, and counts nothing", async () => {
    const w = await promoWorld({}, { publish: false });
    const withCode = await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code);
    const without = await promoOrderReq(w.buyer.token, w.event.id, one(w), undefined);
    assert.equal(withCode.status, without.status, `${withCode.req}: ${withCode.status} with a code, ${without.status} without`);
    assert.equal(await redemptions(w), 0);
    await publish(w.owner.token, w.org.id, w.event.id);
    expectOk(await promoOrderReq(w.buyer.token, w.event.id, one(w), w.promo.code), 201);
  });
});
