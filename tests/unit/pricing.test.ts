import { test } from "node:test";
import assert from "node:assert/strict";
import { discountCents, priceTicket, refundCents, sumOrderMoney, taxCents } from "../../src/shared/pricing.ts";

test("tax rounds half up per ticket", () => {
  assert.equal(taxCents(1050, 1000), 105);
  assert.equal(taxCents(5, 1000), 1);
  assert.equal(taxCents(4, 1000), 0);
  assert.equal(taxCents(15, 1000), 2);
  assert.equal(taxCents(1000, 1300), 130);
  assert.equal(taxCents(0, 2500), 0);
  assert.equal(taxCents(100_000_000 * 2, 2500), 50_000_000);
});

test("percent discount rounds down, amount discount is capped at the price", () => {
  assert.equal(discountCents(999, { discount_type: "percent", discount_value: 15 }), 149);
  assert.equal(discountCents(999, { discount_type: "percent", discount_value: 100 }), 999);
  assert.equal(discountCents(500, { discount_type: "amount", discount_value: 800 }), 500);
  assert.equal(discountCents(500, { discount_type: "amount", discount_value: 1 }), 1);
  assert.equal(discountCents(500, null), 0);
});

test("a ticket's fee is never discounted and tax is on price paid plus fee", () => {
  const t = priceTicket({ price_cents: 1000, fee_cents: 150 }, 1300, { discount_type: "percent", discount_value: 50 });
  assert.deepEqual(t, { price_cents: 1000, discount_cents: 500, price_paid_cents: 500, fee_cents: 150, tax_cents: 85, total_cents: 735 });
  const free = priceTicket({ price_cents: 0, fee_cents: 100 }, 0, null);
  assert.equal(free.total_cents, 100);
});

test("order money is the sum over tickets and keeps the total identity", () => {
  const a = priceTicket({ price_cents: 1999, fee_cents: 250 }, 825, { discount_type: "amount", discount_value: 300 });
  const b = priceTicket({ price_cents: 500, fee_cents: 0 }, 825, null);
  const m = sumOrderMoney([
    { unit: a, quantity: 3 },
    { unit: b, quantity: 2 },
  ]);
  assert.equal(m.subtotal_cents, 1999 * 3 + 500 * 2);
  assert.equal(m.total_cents, m.subtotal_cents - m.discount_cents + m.fees_cents + m.tax_cents);
  assert.equal(m.total_cents, a.total_cents * 3 + b.total_cents * 2);
});

test("a refund keeps the fee, an event cancel returns it", () => {
  const t = { price_paid_cents: 900, fee_cents: 100, tax_cents: 130 };
  assert.equal(refundCents(t, "refund"), 1030);
  assert.equal(refundCents(t, "event_cancelled"), 1130);
});
