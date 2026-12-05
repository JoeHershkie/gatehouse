import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { expectError, listAll } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { createTicketType, key, order, orderReq, payReq, register, world } from "../lib/fixtures.ts";
import type { Account, Order, OrderBody } from "../lib/fixtures.ts";
import { SHORT_HOLD_SKIP, cancelReq, entriesFor, getOrder, myOrders, no5xx, remaining } from "../lib/orders.ts";

async function buyers(n: number): Promise<Account[]> {
  const out: Account[] = [];
  for (let i = 0; i < n; i += 25) out.push(...(await Promise.all(Array.from({ length: Math.min(25, n - i) }, () => register()))));
  return out;
}

describe("orders under concurrency", () => {
  test("C-286 C-314 C-315 50 concurrent buyers of a 10-unit ticket type never oversell", { skip: SHORT_HOLD_SKIP }, async () => {
    const w = await world({ tt: { quantity: 10, price_cents: 500 } });
    const people = await buyers(50);
    const results = await Promise.all(people.map((p) => orderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
    no5xx(results);
    const ok = results.filter((r) => r.status === 201);
    assert.equal(ok.length, 10, `expected exactly 10 orders, got ${ok.length}`);
    for (const r of results.filter((x) => x.status !== 201)) expectError(r, 409, "sold_out");
    assert.equal(await remaining(w), 0);
    const paid = await Promise.all(
      results.flatMap((r, i) => (r.status === 201 ? [payReq(people[i]?.token ?? "", r.body.order.id)] : [])),
    );
    no5xx(paid);
    for (const p of paid) assert.equal(p.status, 200, `${p.req} -> ${p.status} ${p.text}`);
    const tickets = paid.reduce((n, p) => n + p.body.tickets.length, 0);
    assert.equal(tickets, 10);
    assert.equal(await remaining(w), 0);
  });

  test("C-286 C-313 concurrent multi-unit and multi-line orders never oversell either ticket type", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const b = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 7 });
    const people = await buyers(30);
    const results = await Promise.all(
      people.map((p, i) =>
        orderReq(p.token, w.event.id, i % 2 ? [{ ticket_type_id: w.tt.id, quantity: 3 }] : [{ ticket_type_id: w.tt.id, quantity: 1 }, { ticket_type_id: b.id, quantity: 2 }]),
      ),
    );
    no5xx(results);
    let soldA = 0;
    let soldB = 0;
    for (const r of results) {
      if (r.status !== 201) {
        expectError(r, 409, "sold_out");
        continue;
      }
      for (const it of r.body.order.items) {
        if (it.ticket_type_id === w.tt.id) soldA += it.quantity;
        if (it.ticket_type_id === b.id) soldB += it.quantity;
      }
    }
    assert.ok(soldA <= 10, `sold ${soldA} of 10`);
    assert.ok(soldB <= 7, `sold ${soldB} of 7`);
    assert.equal(await remaining(w), 10 - soldA);
    assert.equal(await remaining(w, b.id), 7 - soldB);
  });

  test("C-286 C-356 concurrent cancels and new orders keep remaining exact", async () => {
    const w = await world({ tt: { quantity: 5 } });
    const people = await buyers(10);
    const first = await Promise.all(people.slice(0, 5).map((p) => order(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
    assert.equal(await remaining(w), 0);
    const mixed: Res<unknown>[] = await Promise.all([
      ...first.map((o, i) => cancelReq(people[i]?.token ?? "", o.order.id)),
      ...people.slice(5).map((p) => orderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])),
    ]);
    no5xx(mixed);
    const newOrders = mixed.slice(5).filter((r) => r.status === 201).length;
    assert.equal(await remaining(w), 5 - newOrders);
  });

  test("C-339 20 concurrent requests with one Idempotency-Key produce exactly one order", async () => {
    const w = await world({ tt: { quantity: 100 } });
    const k = key();
    const items = [{ ticket_type_id: w.tt.id, quantity: 2 }];
    const results = await Promise.all(Array.from({ length: 20 }, () => orderReq(w.buyer.token, w.event.id, items, k)));
    no5xx(results);
    const ok = results.filter((r) => r.status === 201);
    assert.ok(ok.length >= 1, "at least one request created the order");
    const ids = new Set(ok.map((r) => r.body.order.id));
    assert.equal(ids.size, 1, `requests returned ${ids.size} different orders`);
    assert.equal((await myOrders(w.buyer.token)).length, 1);
    assert.equal(await remaining(w), 98);
  });

  test("C-339 concurrent requests with one key for a free order issue its tickets once", async () => {
    const w = await world({ tt: { quantity: 100, price_cents: 0 } });
    const k = key();
    const results = await Promise.all(Array.from({ length: 15 }, () => orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }], k)));
    no5xx(results);
    assert.equal((await myOrders(w.buyer.token)).length, 1);
    const tickets = await listAll<{ id: string }>("/api/me/tickets", w.buyer.token);
    assert.equal(tickets.length, 3);
    assert.equal(await remaining(w), 97);
  });

  test("C-345 C-346 10 concurrent payments of one order succeed once, charge once and issue tickets once", async () => {
    const w = await world({ tt: { price_cents: 2000 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const results = await Promise.all(Array.from({ length: 10 }, () => payReq(w.buyer.token, o.order.id)));
    no5xx(results);
    assert.equal(results.filter((r) => r.status === 200).length, 1, `statuses ${results.map((r) => r.status).join(",")}`);
    for (const r of results.filter((x) => x.status !== 200)) expectError(r, 409, "invalid_order_state");
    const entries = await entriesFor(w, o.order.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.amount_cents, 6000);
    const read = await getOrder(w.buyer.token, o.order.id);
    assert.equal(read.tickets.length, 3);
    const mine = await listAll<{ order_id: string }>("/api/me/tickets", w.buyer.token);
    assert.equal(mine.filter((t) => t.order_id === o.order.id).length, 3);
  });

  test("C-344 C-357 a payment racing a cancel ends in exactly one consistent state", async () => {
    const w = await world({ tt: { quantity: 20, price_cents: 300 } });
    const orders = await Promise.all(Array.from({ length: 8 }, () => order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
    const raced = await Promise.all(orders.map((o) => Promise.all([payReq(w.buyer.token, o.order.id), cancelReq(w.buyer.token, o.order.id)])));
    let paidCount = 0;
    for (const [i, [pay, cancel]] of raced.entries()) {
      no5xx([pay, cancel]);
      const winners = [pay.status, cancel.status].filter((s) => s === 200).length;
      assert.equal(winners, 1, `order ${i}: pay ${pay.status}, cancel ${cancel.status}`);
      const o = orders[i]?.order as Order;
      const final = await getOrder(w.buyer.token, o.id);
      const entries = await entriesFor(w, o.id);
      if (pay.status === 200) {
        paidCount++;
        assert.equal(final.order.status, "paid");
        assert.equal(entries.length, 1);
        assert.equal(final.tickets.length, 1);
        expectError(cancel, 409, "invalid_order_state");
      } else {
        assert.equal(final.order.status, "cancelled");
        assert.equal(entries.length, 0);
        expectError(pay, 409, "invalid_order_state");
      }
    }
    assert.equal(await remaining(w), 20 - paidCount);
  });

  test("C-286 C-345 concurrent buy-and-pay by many buyers leaves sold tickets equal to paid units", async () => {
    const w = await world({ tt: { quantity: 15, price_cents: 100 } });
    const people = await buyers(40);
    const flows = await Promise.all(
      people.map(async (p) => {
        const r = await orderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
        if (r.status !== 201) return { r, paid: null as Res<OrderBody> | null };
        return { r, paid: await payReq(p.token, r.body.order.id) };
      }),
    );
    no5xx(flows.map((f) => f.r));
    const paid = flows.filter((f) => f.paid?.status === 200).length;
    assert.equal(paid, 15);
    assert.equal(await remaining(w), 0);
  });
});
