import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { expectError, listAll } from "../lib/http.ts";
import { key, payReq, register } from "../lib/fixtures.ts";
import type { Account, Order } from "../lib/fixtures.ts";
import { no5xx } from "../lib/orders.ts";
import { promoOrderReq, promoWorld, redemptions } from "../lib/promos.ts";

async function buyers(n: number): Promise<Account[]> {
  const out: Account[] = [];
  for (let i = 0; i < n; i += 25) out.push(...(await Promise.all(Array.from({ length: Math.min(25, n - i) }, () => register()))));
  return out;
}

describe("promo codes under concurrency", () => {
  test("C-737 C-727 C-869 40 users racing for a code with max_redemptions 5 get exactly 5 orders; the rest get 409 promo_code_exhausted", async () => {
    const w = await promoWorld({ max_redemptions: 5 });
    const people = await buyers(40);
    const results = await Promise.all(people.map((p) => promoOrderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code)));
    no5xx(results);
    const won = results.filter((r) => r.status === 201);
    assert.equal(won.length, 5, `expected exactly 5 orders with the code, got ${won.length}`);
    for (const r of results.filter((x) => x.status !== 201)) expectError(r, 409, "promo_code_exhausted");
    const paid = await Promise.all(results.flatMap((r, i) => (r.status === 201 ? [payReq(people[i]?.token ?? "", r.body.order.id)] : [])));
    no5xx(paid);
    for (const p of paid) assert.equal(p.status, 200, `${p.req} -> ${p.status} ${p.text}`);
    assert.equal(await redemptions(w), 5);
  });

  test("C-738 C-728 C-870 one user firing the same code 15 times at once with different keys gets exactly one order", async () => {
    const w = await promoWorld();
    const results = await Promise.all(Array.from({ length: 15 }, () => promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code, key())));
    no5xx(results);
    const won = results.filter((r) => r.status === 201);
    assert.equal(won.length, 1, `expected exactly one order with the code, got ${won.length}`);
    for (const r of results.filter((x) => x.status !== 201)) expectError(r, 409, "promo_code_already_used");
    const first = won[0];
    assert.ok(first);
    assert.equal((await payReq(w.buyer.token, first.body.order.id)).status, 200);
    assert.equal(await redemptions(w), 1);
    const mine = (await listAll<Order>("/api/me/orders", w.buyer.token)).filter((o) => o.event_id === w.event.id);
    assert.equal(mine.length, 1);
  });

  test("C-737 C-738 C-742 the same key replayed at once by one user makes one order and one redemption", async () => {
    const w = await promoWorld({ max_redemptions: 3 });
    const k = key();
    const results = await Promise.all(Array.from({ length: 10 }, () => promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code, k)));
    no5xx(results);
    const ids = new Set(results.filter((r) => r.status === 200 || r.status === 201).map((r) => r.body.order.id));
    assert.equal(ids.size, 1, `one key must make one order, got ${ids.size}`);
    for (const r of results) assert.ok(r.status === 200 || r.status === 201 || r.status === 409, `${r.req} -> ${r.status} ${r.text}`);
    const [id] = [...ids];
    assert.ok(id);
    assert.equal((await payReq(w.buyer.token, id)).status, 200);
    assert.equal(await redemptions(w), 1);
  });

  test("C-737 C-738 many users each firing twice at a code with max_redemptions 6: at most 6 orders, at most one per user", async () => {
    const w = await promoWorld({ max_redemptions: 6 });
    const people = await buyers(12);
    const calls = people.flatMap((p) => [0, 1].map(() => ({ p, r: promoOrderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code, key()) })));
    const results = await Promise.all(calls.map(async (c) => ({ p: c.p, r: await c.r })));
    no5xx(results.map((x) => x.r));
    const won = results.filter((x) => x.r.status === 201);
    assert.equal(won.length, 6, `expected exactly 6 orders with the code, got ${won.length}`);
    assert.equal(new Set(won.map((x) => x.p.user.id)).size, won.length, "a user redeemed the code twice");
    for (const x of results.filter((y) => y.r.status !== 201)) {
      assert.equal(x.r.status, 409, `${x.r.req} -> ${x.r.status} ${x.r.text}`);
      assert.ok(["promo_code_exhausted", "promo_code_already_used"].includes(x.r.err?.code ?? ""), `unexpected code ${x.r.err?.code}`);
    }
    const paid = await Promise.all(won.map((x) => payReq(x.p.token, x.r.body.order.id)));
    no5xx(paid);
    assert.equal(await redemptions(w), 6);
  });
});
