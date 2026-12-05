import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import { createTicketType, ledger, payReq, refundReq, world } from "../lib/fixtures.ts";
import type { Order, OrderBody, Ticket, World } from "../lib/fixtures.ts";
import { buy, moneyOf, orderWith, pricedWorld, promo, summaryMoney, taxOf, ticketMoney } from "../lib/pricing.ts";
import { entriesFor } from "../lib/orders.ts";
import { createSeated, labels } from "../lib/seats.ts";
import type { SeatLine } from "../lib/seats.ts";
import type { Res } from "../lib/http.ts";
import { key } from "../lib/fixtures.ts";

function mixedOrder(token: string, eventId: string, items: SeatLine[], code?: string): Promise<Res<OrderBody>> {
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem: key(), body: code === undefined ? { items } : { items, promo_code: code } });
}

function only<T>(list: T[], what: string): T {
  const [x] = list;
  assert.ok(x, what);
  return x;
}

async function orgOrder(w: World, orderId: string): Promise<OrderBody> {
  return expectOk(await api<OrderBody>("GET", `/api/orders/${orderId}`, { token: w.buyer.token }));
}

describe("money edges (Addendum B)", { concurrency: true }, () => {
  test("C-756 C-757 C-763 tax is rounded per ticket and then summed, never rounded once on the order total", async () => {
    const w = await pricedWorld({ price: 5, bps: 1000 });
    const o = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    for (const t of o.tickets) assert.equal(ticketMoney(t).tax, 1, "each ticket: 5 × 10% = 0.5, a half, rounds up to 1");
    const m = moneyOf(o.order);
    assert.equal(m.tax, 3, "the order's tax is the sum of the tickets' 1 + 1 + 1, not round(1.5) = 2");
    assert.equal(m.total, 18, "15 + 3");
    const [entry] = await entriesFor(w, o.order.id);
    assert.equal(entry?.amount_cents, 18, "the payment entry is the order's total_cents");
  });

  test("C-758 C-763 a percent discount is floored per ticket and then summed, never taken once on the subtotal", async () => {
    const w = await pricedWorld({ price: 999 });
    const p = await promo(w, { discount_type: "percent", discount_value: 33 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }], p.code), 201);
    const m = moneyOf(o.order);
    assert.equal(m.subtotal, 2997);
    assert.equal(m.discount, 987, "floor(999 × 33 / 100) = 329 per ticket, × 3 = 987 (not floor(2997 × 0.33) = 989)");
    assert.equal(m.total, 2010);
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    for (const t of paid.tickets) assert.equal(ticketMoney(t).paid, 670, "each ticket pays 999 - 329");
  });

  test("C-759 C-755 C-756 C-767 an amount code above the price takes the price off only: the fee and the tax on it remain, so the order is pending", async () => {
    const w = await pricedWorld({ price: 500, fee: 100, bps: 1300 });
    const p = await promo(w, { discount_type: "amount", discount_value: 800 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], p.code), 201);
    const m = moneyOf(o.order);
    assert.deepEqual(m, { subtotal: 1000, discount: 1000, fees: 200, tax: 26, total: 226 }, "discount capped at the price; tax 13% of the 100 fee per ticket");
    assert.equal(o.order.status, "pending", "a total above 0 is not free");
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    for (const t of paid.tickets) assert.deepEqual({ ...ticketMoney(t), refunded: 0 }, { paid: 0, fee: 100, tax: 13, refunded: 0 });
    const [entry] = await entriesFor(w, o.order.id);
    assert.equal(entry?.amount_cents, 226);
  });

  test("C-758 C-767 C-755 a 100 percent code on a type with a fee leaves fee plus tax to pay: pending, not free", async () => {
    const w = await pricedWorld({ price: 2000, fee: 150, bps: 1000 });
    const p = await promo(w, { discount_type: "percent", discount_value: 100 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], p.code), 201);
    assert.equal(o.order.status, "pending");
    assert.deepEqual(moneyOf(o.order), { subtotal: 2000, discount: 2000, fees: 150, tax: 15, total: 165 });
    assert.deepEqual(o.tickets, [], "pending orders carry no tickets yet");
  });

  test("C-766 C-326 C-731 C-730 a fully discounted order is paid at once with no ledger entry, counts one redemption, and blocks the code for that user", async () => {
    const w = await pricedWorld({ price: 2000, bps: 2500 });
    const p = await promo(w, { discount_type: "percent", discount_value: 100, max_redemptions: 3 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], p.code), 201);
    assert.equal(o.order.status, "paid", "total 0 with 25% tax on 0 is free");
    assert.equal(o.order.total_cents, 0);
    assert.equal(o.tickets.length, 2, "tickets are issued at once");
    for (const t of o.tickets) assert.ok(t.code, "the buyer sees each code");
    assert.deepEqual(await entriesFor(w, o.order.id), [], "no ledger entry for a free order");
    expectError(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], p.code), 409, "promo_code_already_used");
    const list = expectOk(await api<{ items: { id: string; redemptions: number }[] }>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}/promo-codes`, { token: w.owner.token }));
    assert.equal(list.items.find((x) => x.id === p.id)?.redemptions, 1);
  });

  test("C-772 C-773 C-775 C-776 C-779 C-780 refunding a 100 percent discounted ticket with a fee pays back only its tax; the fee stays in the summary", async () => {
    const w = await pricedWorld({ price: 2000, fee: 100, bps: 1000 });
    const p = await promo(w, { discount_type: "percent", discount_value: 100 });
    const paid = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], p.code);
    assert.equal(paid.order.total_cents, 110, "0 price + 100 fee + 10 tax");
    const t = only(paid.tickets, "the ticket");
    const r = expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, [t.id]), 201);
    assert.equal(r.refund.amount_cents, 10, "price_paid 0 + tax 10; fees are not refunded");
    const after = only((await orgOrder(w, paid.order.id)).tickets, "the ticket after");
    assert.equal(after.status, "void");
    assert.equal(after.refunded_cents, 10);
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual({ gross: l.summary.gross_cents, refunded: l.summary.refunded_cents, net: l.summary.net_cents }, { gross: 110, refunded: 10, net: 100 });
    assert.deepEqual(summaryMoney(l.summary), { fees: 100, tax: 0 }, "the fee was charged and kept; the tax was charged and paid back");
  });

  test("C-263 C-265 C-021 C-762 an order of 1,000 tickets at the top price, fee and tax totals 250,000,000,000 cents exactly", async () => {
    const w = await world({ event: { tax_rate_bps: 2500 }, tt: { price_cents: 100_000_000, fee_cents: 100_000_000, quantity: 1_000_000, max_per_order: 1000 } });
    const res = await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1000 }]);
    assert.ok(res.status < 500, `${res.req}: a valid order at the spec's limits gave ${res.status} ${res.text.slice(0, 300)}`);
    const o = expectOk(res, 201);
    assert.deepEqual(moneyOf(o.order), { subtotal: 100_000_000_000, discount: 0, fees: 100_000_000_000, tax: 50_000_000_000, total: 250_000_000_000 });
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    assert.equal(paid.tickets.length, 1000);
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.gross_cents, 250_000_000_000);
    assert.deepEqual(summaryMoney(l.summary), { fees: 100_000_000_000, tax: 50_000_000_000 });
  });

  test("C-263 C-265 C-021 C-350 without fees or tax, 1,000 tickets at 100,000,000 cents total 100,000,000,000 and pay as one ledger entry", async () => {
    const w = await world({ tt: { price_cents: 100_000_000, quantity: 1000, max_per_order: 1000 } });
    const res = await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1000 }]);
    assert.ok(res.status < 500, `${res.req}: ${res.status} ${res.text.slice(0, 300)}`);
    const o = expectOk(res, 201);
    assert.equal(o.order.total_cents, 100_000_000_000);
    expectOk(await payReq(w.buyer.token, o.order.id));
    const entries = await entriesFor(w, o.order.id);
    assert.deepEqual(entries.map((e) => [e.type, e.amount_cents]), [["payment", 100_000_000_000]]);
  });

  test("C-706 C-760 C-807 C-817 a code limited to a seated type discounts only the seats in an order that mixes seated and unseated lines", async () => {
    const w = await pricedWorld({ price: 1000, bps: 0 });
    const seated = await createSeated(w.owner.token, w.org.id, w.event.id, labels(4, "R"), { price_cents: 3000, fee_cents: 50 });
    const p = await promo(w, { discount_type: "percent", discount_value: 50, ticket_type_ids: [seated.id] });
    const made = expectOk(
      await mixedOrder(
        w.buyer.token,
        w.event.id,
        [
          { ticket_type_id: w.tt.id, quantity: 2 },
          { ticket_type_id: seated.id, seats: ["r2", "R3"] },
        ],
        p.code,
      ),
      201,
    );
    const o = expectOk(await payReq(w.buyer.token, made.order.id));
    assert.deepEqual(moneyOf(o.order), { subtotal: 8000, discount: 3000, fees: 100, tax: 0, total: 5100 });
    const bySeat = (t: Ticket) => t.seat ?? null;
    const seats = o.tickets.map(bySeat);
    assert.deepEqual(seats.filter((x) => x !== null).sort(), ["R2", "R3"], "seat labels as created");
    assert.equal(seats.filter((x) => x === null).length, 2, "unseated tickets have seat null");
    for (const t of o.tickets) {
      const want = t.ticket_type_id === seated.id ? { paid: 1500, fee: 50 } : { paid: 1000, fee: 0 };
      assert.deepEqual({ paid: ticketMoney(t).paid, fee: ticketMoney(t).fee }, want, `ticket of ${t.ticket_type_id}`);
    }
  });

  test("C-313 C-814 C-315 an order mixing seats and a sold-out unseated line holds neither", async () => {
    const w = await pricedWorld({ price: 1000, quantity: 1 });
    const seated = await createSeated(w.owner.token, w.org.id, w.event.id, labels(3, "M"));
    await buy(w.staff.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(
      await mixedOrder(w.buyer.token, w.event.id, [
        { ticket_type_id: seated.id, seats: ["M1", "M2"] },
        { ticket_type_id: w.tt.id, quantity: 1 },
      ]),
      409,
      "sold_out",
    );
    const map = expectOk(await api<{ items: { label: string; status: string }[] }>("GET", `/api/events/${w.event.id}/ticket-types/${seated.id}/seats`));
    assert.deepEqual(map.items.map((s) => s.status), ["available", "available", "available"]);
  });

  test("C-756 C-757 C-748 tax at the rate bounds: 0 bps adds nothing, 1 bps rounds 4,999 down and 5,000 up, 2,500 bps rounds a quarter of 2 up", async () => {
    const cases: [number, number, number, number][] = [
      [0, 99_999, 0, 0],
      [1, 4999, 0, 0],
      [1, 5000, 0, 1],
      [2500, 1, 1, 1],
      [2500, 1, 0, 0],
      [2500, 3, 0, 1],
      [2500, 6, 0, 2],
    ];
    for (const [bps, price, fee, tax] of cases) {
      assert.equal(taxOf(price + fee, bps), tax, "the case table matches the spec formula");
      const w = await pricedWorld({ price, fee, bps });
      const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
      assert.equal(moneyOf(o.order).tax, tax, `${bps} bps on ${price} + ${fee}: tax ${tax}`);
      assert.equal(o.order.total_cents, price + fee + tax);
      assert.equal(o.order.status, price + fee + tax === 0 ? "paid" : "pending");
    }
  });

  test("C-768 C-752 a pending order keeps its price when the type's price, fee and the event's tax change before payment", async () => {
    const w = await pricedWorld({ price: 1000, fee: 100, bps: 500 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]), 201);
    const before: Order = o.order;
    expectOk(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.tt.id}`, { token: w.owner.token, body: { price_cents: 0, fee_cents: 0 } }));
    expectOk(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { tax_rate_bps: 2500 } }));
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    assert.deepEqual(moneyOf(paid.order), moneyOf(before));
    assert.equal(paid.order.total_cents, 2310, "2 × (1000 + 100 + 55)");
    const [entry] = await entriesFor(w, o.order.id);
    assert.equal(entry?.amount_cents, 2310);
    const free = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 0, fee_cents: 0 });
    const f = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: free.id, quantity: 1 }]), 201);
    assert.equal(f.order.status, "paid", "a new order of the now-free type is free even at 25% tax");
  });
});
