import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "./lib/http.ts";
import type { Res } from "./lib/http.ts";
import { createTicketType, futureIso, key, payReq, register } from "./lib/fixtures.ts";
import type { OrderBody, OrderItem } from "./lib/fixtures.ts";
import { createPromo, freshCode, promoOrderReq, promoWorld, readPromo, redemptions } from "./lib/promos.ts";
import type { PromoWorld } from "./lib/promos.ts";
import { labels, seatedWorld } from "./lib/seats.ts";

const DAY = 86_400_000;

function one(ttId: string): OrderItem[] {
  return [{ ticket_type_id: ttId, quantity: 1 }];
}

async function paid(token: string, res: Res<OrderBody>): Promise<OrderBody> {
  const o = expectOk(res, 201);
  if (o.order.status === "paid") return o;
  return expectOk(await payReq(token, o.order.id));
}

async function closedType(w: PromoWorld): Promise<string> {
  const tt = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 2000, quantity: 10, sales_start: futureIso(-2 * DAY), sales_end: futureIso(-3_600_000) });
  return tt.id;
}

function seatPromoReq(token: string, eventId: string, ttId: string, seats: string[], promo?: string): Promise<Res<OrderBody>> {
  const body: Record<string, unknown> = { items: [{ ticket_type_id: ttId, seats }] };
  if (promo !== undefined) body.promo_code = promo;
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem: key(), body });
}

describe("order creation: which error wins when two apply", () => {
  test("C-052 C-720 C-867 C-073 C-320 an unknown code on a type whose sales have ended is 400 invalid_promo_code, not 409 sales_closed (D5, answered by Pierre 4:02 PM)", async () => {
    const w = await promoWorld();
    const closed = await closedType(w);
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(closed), undefined), 409, "sales_closed");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(closed), freshCode()), 400, "invalid_promo_code");
    assert.equal(await redemptions(w), 0);
  });

  test("C-073 C-320 C-870 C-730 a code the user already used, on a type whose sales have ended, is 409 sales_closed, not promo_code_already_used (D5, answered by Pierre 4:02 PM)", async () => {
    const w = await promoWorld();
    const closed = await closedType(w);
    await paid(w.buyer.token, await promoOrderReq(w.buyer.token, w.event.id, one(w.tt.id), w.promo.code));
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w.tt.id), w.promo.code), 409, "promo_code_already_used");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(closed), w.promo.code), 409, "sales_closed");
    assert.equal(await redemptions(w), 1);
  });

  test("C-870 C-730 C-869 C-727 a code the user already used that is also exhausted is 409 promo_code_already_used, not promo_code_exhausted (D5, answered by Pierre 4:02 PM)", async () => {
    const w = await promoWorld({ max_redemptions: 1 });
    await paid(w.buyer.token, await promoOrderReq(w.buyer.token, w.event.id, one(w.tt.id), w.promo.code));
    const other = await register();
    expectError(await promoOrderReq(other.token, w.event.id, one(w.tt.id), w.promo.code), 409, "promo_code_exhausted");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w.tt.id), w.promo.code), 409, "promo_code_already_used");
    assert.equal(await redemptions(w), 1);
  });

  test("C-869 C-727 C-072 C-314 an exhausted code on a sold-out type is 409 promo_code_exhausted, not sold_out (D5, answered by Pierre 4:02 PM)", async () => {
    const w = await promoWorld({ max_redemptions: 1 }, { tt: { quantity: 1 } });
    const other = await register();
    await paid(other.token, await promoOrderReq(other.token, w.event.id, one(w.tt.id), w.promo.code));
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w.tt.id), undefined), 409, "sold_out");
    expectError(await promoOrderReq(w.buyer.token, w.event.id, one(w.tt.id), w.promo.code), 409, "promo_code_exhausted");
    assert.equal(await redemptions(w), 1);
  });

  test("C-869 C-727 C-872 C-813 an exhausted code on a seat that is already sold is 409 promo_code_exhausted, not seat_unavailable (D5, answered by Pierre 4:02 PM)", async () => {
    const w = await seatedWorld(labels(3), { price_cents: 2000 });
    const promo = await createPromo(w.owner.token, w.org.id, w.event.id, { max_redemptions: 1 });
    const [first] = w.labels;
    assert.ok(first);
    const other = await register();
    await paid(other.token, await seatPromoReq(other.token, w.event.id, w.seated.id, [first], promo.code));
    expectError(await seatPromoReq(w.buyer.token, w.event.id, w.seated.id, [first]), 409, "seat_unavailable");
    expectError(await seatPromoReq(w.buyer.token, w.event.id, w.seated.id, [first], promo.code), 409, "promo_code_exhausted");
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, promo.id)).redemptions, 1);
  });
});
