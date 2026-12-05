import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk, listAll } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { key, ledger, paidOrder, refundReq, register, world } from "../lib/fixtures.ts";
import type { OrderBody } from "../lib/fixtures.ts";
import { boughtWorld, getOrder } from "../lib/money.ts";

function no5xx(all: Pick<Res<unknown>, "status" | "req" | "text">[]): void {
  for (const r of all) assert.ok(r.status < 500, `${r.req}: ${r.status} ${r.text.slice(0, 200)}`);
}

describe("refunds and ledger under concurrency", () => {
  test("C-402 C-400 C-401 C-397 C-398 C-399 after concurrent buying and refunding the summary matches every paid order and refunded ticket", async () => {
    const w = await world({ tt: { price_cents: 1000, quantity: 500 } });
    const buyers = await Promise.all(Array.from({ length: 20 }, () => register()));
    const orders: OrderBody[] = await Promise.all(buyers.map((b) => paidOrder(b.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }])));
    const extraBuyers = await Promise.all(Array.from({ length: 10 }, () => register()));
    const [refunds, more] = await Promise.all([
      Promise.all(orders.slice(0, 10).map((o) => refundReq(w.owner.token, w.org.id, o.order.id, [o.tickets[0]?.id ?? ""]))),
      Promise.all(extraBuyers.map((b) => paidOrder(b.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]))),
    ]);
    no5xx(refunds);
    for (const r of refunds) assert.equal(r.status, 201, `${r.req}: ${r.text}`);
    const l = await ledger(w.owner.token, w.org.id);
    const gross = orders.length * 2000 + more.length * 1000;
    assert.equal(l.summary.gross_cents, gross);
    assert.equal(l.summary.refunded_cents, 10 * 1000);
    assert.equal(l.summary.net_cents, gross - 10_000);
    const all = await listAll<{ type: string; amount_cents: number }>(`/api/orgs/${w.org.id}/ledger`, w.owner.token);
    assert.equal(all.filter((e) => e.type === "payment").length, 30);
    assert.equal(all.filter((e) => e.type === "refund").length, 10);
  });

  test("C-389 C-386 concurrent refunds of the same ticket with different keys refund it exactly once", async () => {
    const w = await boughtWorld(2, { tt: { price_cents: 1700 } });
    const t0 = w.paid.tickets[0];
    assert.ok(t0);
    const all = await Promise.all(Array.from({ length: 10 }, () => refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id], key())));
    no5xx(all);
    assert.equal(all.filter((r) => r.status === 201).length, 1, all.map((r) => r.status).join(","));
    for (const r of all.filter((x) => x.status !== 201)) {
      assert.equal(r.status, 409);
      assert.equal(r.err?.code, "already_refunded");
    }
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.type === "refund").length, 1);
    assert.equal(l.summary.refunded_cents, 1700);
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "partially_refunded");
  });

  test("C-563 C-389 concurrent refunds with the same key produce one refund", async () => {
    const w = await boughtWorld(3, { tt: { price_cents: 900 } });
    const t0 = w.paid.tickets[0];
    assert.ok(t0);
    const k = key();
    const all = await Promise.all(Array.from({ length: 10 }, () => refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id], k)));
    no5xx(all);
    const ok = all.filter((r) => r.status === 201);
    assert.ok(ok.length >= 1, all.map((r) => r.status).join(","));
    assert.equal(new Set(ok.map((r) => r.body.refund.id)).size, 1);
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.type === "refund").length, 1);
    assert.equal(l.summary.refunded_cents, 900);
  });

  test("C-388 C-383 concurrent refunds of disjoint tickets of one order all apply and the order ends refunded", async () => {
    const w = await boughtWorld(6, { tt: { price_cents: 500 } });
    const all = await Promise.all(w.paid.tickets.map((t) => refundReq(w.owner.token, w.org.id, w.paid.order.id, [t.id])));
    no5xx(all);
    for (const r of all) assert.equal(r.status, 201, `${r.req}: ${r.text}`);
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "refunded");
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.refunded_cents, 3000);
    assert.equal(l.items.filter((e) => e.type === "refund").length, 6);
  });

  test("C-402 C-401 concurrent refunds racing an event cancellation never refund a ticket twice", async () => {
    const w = await world({ tt: { price_cents: 1300, quantity: 100 } });
    const buyers = await Promise.all(Array.from({ length: 8 }, () => register()));
    const orders = await Promise.all(buyers.map((b) => paidOrder(b.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }])));
    const [refunds, cancel] = await Promise.all([
      Promise.all(orders.map((o) => refundReq(w.owner.token, w.org.id, o.order.id, [o.tickets[0]?.id ?? ""]))),
      api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }),
    ]);
    no5xx([...refunds, cancel]);
    expectOk(cancel);
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.gross_cents, 8 * 2600);
    assert.equal(l.summary.refunded_cents, 8 * 2600);
    assert.equal(l.summary.net_cents, 0);
  });
});
