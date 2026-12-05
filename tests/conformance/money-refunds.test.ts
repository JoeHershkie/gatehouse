import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { expectOk } from "./lib/http.ts";
import { ledger, refundReq, register, ticketTypeBody } from "./lib/fixtures.ts";
import type { OrderBody, Ticket } from "./lib/fixtures.ts";
import { cancelEvent, postTicketType } from "./lib/events.ts";
import { csvText, importCsv } from "./lib/files.ts";
import { checkIn, getOrder, myTickets } from "./lib/money.ts";
import { buy, moneyOf, pricedWorld, promo, summaryMoney, ticketMoney } from "./lib/pricing.ts";

function first(o: OrderBody): Ticket {
  const t = o.tickets[0];
  assert.ok(t, `order ${o.order.id} has tickets`);
  return t;
}

async function voidTickets(token: string, orders: OrderBody[]): Promise<Ticket[]> {
  const reads = await Promise.all(orders.map((o) => getOrder(token, o.order.id)));
  return reads.flatMap((r) => r.tickets).filter((t) => t.status === "void");
}

describe("refunds with fees and tax", () => {
  test("C-772 C-773 C-775 C-776 a refund returns price_paid + tax for each ticket and keeps the fee; the voided ticket records refunded_cents and the other keeps 0", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const o = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const t0 = first(o);
    const r = expectOk(await refundReq(w.owner.token, w.org.id, o.order.id, [t0.id]), 201);
    assert.equal(r.refund.amount_cents, 1163, "price 1000 + tax 163, without the 250 fee");
    const read = await getOrder(w.buyer.token, o.order.id);
    const voided = read.tickets.find((t) => t.id === t0.id);
    const kept = read.tickets.find((t) => t.id !== t0.id);
    assert.ok(voided && kept);
    assert.equal(voided.status, "void");
    assert.deepEqual(ticketMoney(voided), { paid: 1000, fee: 250, tax: 163, refunded: 1163 });
    assert.equal(kept.status, "valid");
    assert.equal(ticketMoney(kept).refunded, 0);
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items.map((e) => [e.type, e.amount_cents]), [["payment", 2826], ["refund", 1163]]);
  });

  test("C-772 C-776 a discounted ticket refunds what was paid for it, not the list price", async () => {
    const w = await pricedWorld({ price: 2000, bps: 1000 });
    const p = await promo(w, { discount_type: "percent", discount_value: 50 });
    const o = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], p.code);
    const r = expectOk(await refundReq(w.owner.token, w.org.id, o.order.id, [first(o).id]), 201);
    assert.equal(r.refund.amount_cents, 1100);
  });

  test("C-776 C-772 a refund across ticket types is the sum of its tickets' refunded_cents", async () => {
    const w = await pricedWorld({ price: 1000, fee: 100, bps: 500 });
    const vip = expectOk(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody({ price_cents: 3333, fee_cents: 444 })), 201).ticket_type;
    const o = await buy(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 2 },
      { ticket_type_id: vip.id, quantity: 1 },
    ]);
    const ga = o.tickets.find((t) => t.ticket_type_id === w.tt.id);
    const v = o.tickets.find((t) => t.ticket_type_id === vip.id);
    assert.ok(ga && v);
    const r = expectOk(await refundReq(w.owner.token, w.org.id, o.order.id, [ga.id, v.id]), 201);
    const read = await getOrder(w.buyer.token, o.order.id);
    const refunded = read.tickets.filter((t) => r.refund.ticket_ids.includes(t.id)).map((t) => ticketMoney(t).refunded);
    assert.equal(r.refund.amount_cents, refunded.reduce((s, x) => s + x, 0));
    assert.equal(r.refund.amount_cents, (1000 + 55) + (3333 + 189));
  });

  test("C-772 C-773 refunding a price-0 ticket with a fee returns only its tax", async () => {
    const w = await pricedWorld({ price: 0, fee: 200, bps: 1000 });
    const o = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const r = expectOk(await refundReq(w.owner.token, w.org.id, o.order.id, [first(o).id]), 201);
    assert.equal(r.refund.amount_cents, 20);
    assert.equal(r.order.status, "refunded");
  });
});

describe("event cancel with fees and tax", () => {
  test("C-774 C-775 cancelling an event pays back price_paid + fee + tax for each valid ticket, checked-in ones included", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const o = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const code = first(o).code;
    assert.ok(code);
    expectOk(await checkIn(w.staff.token, w.org.id, w.event.id, code));
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const read = await getOrder(w.buyer.token, o.order.id);
    for (const t of read.tickets) {
      assert.equal(t.status, "void");
      assert.deepEqual(ticketMoney(t), { paid: 1000, fee: 250, tax: 163, refunded: 1413 });
    }
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items.map((e) => [e.type, e.amount_cents]), [["payment", 2826], ["refund", 2826]]);
    assert.equal(l.summary.net_cents, 0);
    assert.deepEqual(summaryMoney(l.summary), { fees: 0, tax: 0 });
  });

  test("C-774 C-775 C-779 C-780 cancelling after a partial refund pays the remaining tickets in full; the ticket refunded earlier keeps its refunded_cents and its fee stays charged", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const o = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const t0 = first(o);
    expectOk(await refundReq(w.owner.token, w.org.id, o.order.id, [t0.id]), 201);
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const read = await getOrder(w.buyer.token, o.order.id);
    assert.equal(read.tickets.find((t) => t.id === t0.id)?.refunded_cents, 1163);
    assert.equal(read.tickets.find((t) => t.id !== t0.id)?.refunded_cents, 1413);
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items.filter((e) => e.type === "refund").map((e) => e.amount_cents), [1163, 1413]);
    assert.equal(l.summary.gross_cents, 2826);
    assert.equal(l.summary.refunded_cents, 2576);
    assert.equal(l.summary.net_cents, 250);
    assert.deepEqual(summaryMoney(l.summary), { fees: 250, tax: 0 });
  });

  test("C-774 C-775 C-771 an event cancel voids imported tickets with refunded_cents 0 and pays nothing for them", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const guest = await register();
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[guest.email, "Guest", w.tt.name]])));
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const t = (await myTickets(guest.token)).find((x) => x.event_id === w.event.id);
    assert.ok(t);
    assert.equal(t.status, "void");
    assert.deepEqual(ticketMoney(t), { paid: 0, fee: 0, tax: 0, refunded: 0 });
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.refunded_cents, 0);
  });
});

describe("ledger with fees and tax", () => {
  test("C-777 a payment entry is the order's total_cents, discount, fee and tax included", async () => {
    const w = await pricedWorld({ price: 1999, fee: 199, bps: 1300 });
    const p = await promo(w, { discount_type: "amount", discount_value: 500 });
    const o = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }], p.code);
    const m = moneyOf(o.order);
    assert.equal(m.total, 3 * (1499 + 199) + 3 * 221);
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items.map((e) => [e.type, e.order_id, e.amount_cents]), [["payment", o.order.id, m.total]]);
    assert.equal(l.summary.gross_cents, m.total);
  });

  test("C-778 C-779 C-780 summary fees_cents and tax_cents are the fees and tax charged and not refunded, after each purchase, refund and event cancel", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const o1 = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const other = await register();
    const o2 = await buy(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    let l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(Object.keys(l.summary).sort(), ["fees_cents", "gross_cents", "net_cents", "refunded_cents", "tax_cents"]);
    assert.deepEqual(summaryMoney(l.summary), { fees: 750, tax: 489 });
    expectOk(await refundReq(w.owner.token, w.org.id, o1.order.id, [first(o1).id]), 201);
    l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(summaryMoney(l.summary), { fees: 750, tax: 326 }, "a refund keeps the fee and returns the tax");
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(summaryMoney(l.summary), { fees: 250, tax: 0 }, "an event cancel returns the fees of tickets still valid");
    assert.equal(l.summary.gross_cents, o1.order.total_cents + o2.order.total_cents);
  });

  test("C-781 C-400 gross equals the totals of every paid order, and refunded_cents equals the sum of refunded_cents over every void ticket", async () => {
    const w = await pricedWorld({ price: 1500, fee: 120, bps: 875 });
    const p = await promo(w, { discount_type: "percent", discount_value: 20 });
    const a = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }], p.code);
    const b = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const [a0, a1] = a.tickets;
    const b0 = first(b);
    assert.ok(a0 && a1);
    expectOk(await refundReq(w.owner.token, w.org.id, a.order.id, [a0.id, a1.id]), 201);
    expectOk(await refundReq(w.owner.token, w.org.id, b.order.id, [b0.id]), 201);
    const voided = await voidTickets(w.buyer.token, [a, b]);
    assert.equal(voided.length, 3);
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.gross_cents, a.order.total_cents + b.order.total_cents);
    assert.equal(l.summary.refunded_cents, voided.reduce((s, t) => s + ticketMoney(t).refunded, 0));
    assert.equal(l.summary.refunded_cents, l.items.filter((e) => e.type === "refund").reduce((s, e) => s + e.amount_cents, 0));
    assert.equal(l.summary.net_cents, l.summary.gross_cents - l.summary.refunded_cents);
  });
});
