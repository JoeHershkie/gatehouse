import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { createEvent, createOrg, createTicketType, ledger, orderReq, paidOrder, register, ticketType, world } from "../lib/fixtures.ts";
import type { Account, OrderBody } from "../lib/fixtures.ts";
import { cancelEvent, orderAs, patchTicketType, publishReq } from "../lib/events.ts";

async function buyers(n: number): Promise<Account[]> {
  return Promise.all(Array.from({ length: n }, () => register()));
}

function statuses<T>(rs: Res<T>[]): number[] {
  return rs.map((r) => r.status);
}

function codeCounts<T>(rs: Res<T>[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rs) {
    const k = `${r.status}${r.err ? ` ${r.err.code}` : ""}`;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

describe("events under concurrency", () => {
  test("C-274 C-565 C-273 lowering quantity while orders race never leaves sold plus held above quantity", async () => {
    const w = await world({ tt: { quantity: 30, price_cents: 500, max_per_order: 1 } });
    const people = await buyers(30);
    const orders = people.map((p) => orderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]));
    const patches = [15, 20, 10, 25, 12].map((q) => patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: q }));
    const [ors, prs] = await Promise.all([Promise.all(orders), Promise.all(patches)]);
    for (const r of ors) assert.ok(r.status === 201 || (r.status === 409 && r.err?.code === "sold_out"), `order: ${r.status} ${r.text}`);
    for (const r of prs) assert.ok(r.status === 200 || (r.status === 409 && r.err?.code === "quantity_below_sold"), `patch: ${r.status} ${r.text}`);
    const held = ors.filter((r) => r.status === 201).length;
    const tt = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.ok(held <= tt.quantity, `held ${held} exceeds quantity ${tt.quantity}; ${JSON.stringify(codeCounts(ors))}`);
    assert.ok(tt.remaining >= 0, `remaining ${tt.remaining}`);
    assert.equal(tt.remaining, tt.quantity - held, `remaining ${tt.remaining} != quantity ${tt.quantity} - held ${held}`);
  });

  test("C-223 C-253 C-254 concurrent publishes all return 200 and the event is published once", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id);
    await createTicketType(owner.token, org.id, ev.id);
    const rs = await Promise.all(Array.from({ length: 10 }, () => publishReq(owner.token, org.id, ev.id)));
    assert.deepEqual(statuses(rs), Array(10).fill(200), JSON.stringify(codeCounts(rs)));
    for (const r of rs) assert.equal(r.body.event.status, "published");
    expectOk(await api("GET", `/api/events/${ev.id}`));
  });

  test("C-257 C-278 C-401 concurrent cancels: exactly one 200, the rest 409 event_cancelled, refunds written once", async () => {
    const w = await world({ tt: { price_cents: 1000, quantity: 20 } });
    const other = await register();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    await paidOrder(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const rs = await Promise.all(Array.from({ length: 8 }, () => cancelEvent(w.owner.token, w.org.id, w.event.id)));
    const ok = rs.filter((r) => r.status === 200);
    assert.equal(ok.length, 1, `exactly one cancel succeeds: ${JSON.stringify(codeCounts(rs))}`);
    for (const r of rs.filter((x) => x.status !== 200)) {
      assert.equal(r.status, 409, r.text);
      assert.equal(r.err?.code, "event_cancelled");
    }
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.type === "refund").length, 2, JSON.stringify(l.items));
    assert.equal(l.summary.gross_cents, 3000);
    assert.equal(l.summary.refunded_cents, 3000);
    assert.equal(l.summary.net_cents, 0);
  });

  test("C-280 C-311 orders racing an event cancellation end cancelled or are refused with 404", async () => {
    const w = await world({ tt: { price_cents: 800, quantity: 100 } });
    const people = await buyers(20);
    const orders = people.map((p) => orderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]));
    const [ors, cancel] = await Promise.all([Promise.all(orders), cancelEvent(w.owner.token, w.org.id, w.event.id)]);
    expectOk(cancel);
    for (const r of ors) assert.ok(r.status === 201 || (r.status === 404 && r.err?.code === "not_found"), `order: ${r.status} ${r.text}`);
    const created = ors.filter((r): r is Res<OrderBody> => r.status === 201);
    for (const [i, r] of ors.entries()) {
      if (r.status !== 201) continue;
      const after = await orderAs(people[i]?.token ?? "", r.body.order.id);
      assert.equal(after.order.status, "cancelled", `order ${r.body.order.id} left ${after.order.status}`);
    }
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.length, 0);
    assert.ok(created.length <= 20);
  });

  test("C-275 C-277 C-401 cancelling while payments race leaves no paid ticket unrefunded", async () => {
    const w = await world({ tt: { price_cents: 600, quantity: 100 } });
    const people = await buyers(12);
    const pending = await Promise.all(people.map((p) => orderReq(p.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
    for (const r of pending) expectOk(r, 201);
    const pays = pending.map((r, i) =>
      api<OrderBody>("POST", `/api/orders/${r.body.order.id}/pay`, { token: people[i]?.token ?? "", body: { card_number: "4242424242424242" } }),
    );
    const [prs, cancel] = await Promise.all([Promise.all(pays), cancelEvent(w.owner.token, w.org.id, w.event.id)]);
    expectOk(cancel);
    for (const r of prs) assert.ok(r.status === 200 || (r.status === 409 && r.err?.code === "invalid_order_state"), `pay: ${r.status} ${r.text}`);
    for (const [i, r] of pending.entries()) {
      const after = await orderAs(people[i]?.token ?? "", r.body.order.id);
      assert.ok(["cancelled", "refunded"].includes(after.order.status), `order ended ${after.order.status}`);
      for (const t of after.tickets) assert.equal(t.status, "void");
    }
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.gross_cents, l.summary.refunded_cents, JSON.stringify(l.summary));
    assert.equal(l.summary.gross_cents, prs.filter((r) => r.status === 200).length * 600);
  });
});
