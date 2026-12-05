import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "./lib/http.ts";
import { eventBody, ledger, payReq, publish, register, ticketTypeBody, world } from "./lib/fixtures.ts";
import type { Event, EventBody, OrderBody, TicketType, World } from "./lib/fixtures.ts";
import { patchEvent, patchTicketType, postEvent, postTicketType } from "./lib/events.ts";
import { csvText, importCsv } from "./lib/files.ts";
import { getOrder, join, myOrders, myTickets } from "./lib/money.ts";
import { buy, moneyOf, orderWith, pricedWorld, promo, promotedFor, taxOf, ticketMoney } from "./lib/pricing.ts";

async function pricedEvent(w: World, bps: number, price: number, fee: number): Promise<{ event: Event; tt: TicketType }> {
  const event = expectOk(await postEvent(w.owner.token, w.org.id, eventBody({ tax_rate_bps: bps })), 201).event;
  const tt = expectOk(await postTicketType(w.owner.token, w.org.id, event.id, ticketTypeBody({ price_cents: price, fee_cents: fee })), 201).ticket_type;
  await publish(w.owner.token, w.org.id, event.id);
  return { event, tt };
}

async function ticketTypes(w: World, eventId = w.event.id): Promise<TicketType[]> {
  return expectOk(await api<EventBody>("GET", `/api/orgs/${w.org.id}/events/${eventId}`, { token: w.owner.token })).ticket_types;
}

async function created(token: string, eventId: string, ttId: string, quantity = 1): Promise<OrderBody> {
  return expectOk(await orderWith(token, eventId, [{ ticket_type_id: ttId, quantity }]), 201);
}

describe("ticket type fee_cents", () => {
  test("C-746 C-744 fee_cents is accepted on create at 0, 1 and 100,000,000 and returned on the ticket type", async () => {
    const w = await world();
    for (const fee of [0, 1, 100_000_000]) {
      const tt = expectOk(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody({ fee_cents: fee })), 201).ticket_type;
      assert.equal(tt.fee_cents, fee);
      assert.equal((await ticketTypes(w)).find((t) => t.id === tt.id)?.fee_cents, fee, "the stored fee is read back");
    }
  });

  test("C-744 fee_cents below 0, above 100,000,000, fractional or not a number is 400 validation_error and creates nothing", async () => {
    const w = await world();
    const before = (await ticketTypes(w)).length;
    for (const fee of [-1, 100_000_001, 1.5, "100", true, [], {}]) {
      expectError(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody({ fee_cents: fee })), 400, "validation_error");
    }
    assert.equal((await ticketTypes(w)).length, before);
  });

  test("C-745 fee_cents defaults to 0 when omitted", async () => {
    const w = await world();
    const tt = expectOk(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody()), 201).ticket_type;
    assert.equal(tt.fee_cents, 0);
    assert.equal(w.tt.fee_cents, 0, "the world's ticket type, created without a fee, has fee 0");
  });

  test("C-747 C-744 fee_cents is settable on PATCH within 0 to 100,000,000; a value outside is 400 and changes nothing", async () => {
    const w = await world();
    assert.equal(expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { fee_cents: 350 })).ticket_type.fee_cents, 350);
    assert.equal(expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { fee_cents: 100_000_000 })).ticket_type.fee_cents, 100_000_000);
    assert.equal(expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { fee_cents: 0 })).ticket_type.fee_cents, 0);
    for (const fee of [-1, 100_000_001, 2.5, "5"]) {
      expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { fee_cents: fee }), 400, "validation_error");
    }
    assert.equal((await ticketTypes(w)).find((t) => t.id === w.tt.id)?.fee_cents, 0);
  });
});

describe("event tax_rate_bps", () => {
  test("C-750 C-748 tax_rate_bps is accepted on create at 0, 1 and 2,500 and returned on the event", async () => {
    const w = await world();
    for (const bps of [0, 1, 2500]) {
      const ev = expectOk(await postEvent(w.owner.token, w.org.id, eventBody({ tax_rate_bps: bps })), 201).event;
      assert.equal(ev.tax_rate_bps, bps);
      const read = expectOk(await api<EventBody>("GET", `/api/orgs/${w.org.id}/events/${ev.id}`, { token: w.owner.token }));
      assert.equal(read.event.tax_rate_bps, bps);
    }
  });

  test("C-748 tax_rate_bps below 0, above 2,500, fractional or not a number is 400 validation_error", async () => {
    const w = await world();
    for (const bps of [-1, 2501, 12.5, "1300", false, null]) {
      expectError(await postEvent(w.owner.token, w.org.id, eventBody({ tax_rate_bps: bps })), 400, "validation_error");
    }
  });

  test("C-749 tax_rate_bps defaults to 0 when omitted", async () => {
    const w = await world();
    assert.equal(w.event.tax_rate_bps, 0);
    const ev = expectOk(await postEvent(w.owner.token, w.org.id, eventBody()), 201).event;
    assert.equal(ev.tax_rate_bps, 0);
  });

  test("C-751 C-748 tax_rate_bps is settable on PATCH within 0 to 2,500; a value outside is 400 and changes nothing", async () => {
    const w = await world();
    assert.equal(expectOk(await patchEvent(w.owner.token, w.org.id, w.event.id, { tax_rate_bps: 1300 })).event.tax_rate_bps, 1300);
    assert.equal(expectOk(await patchEvent(w.owner.token, w.org.id, w.event.id, { tax_rate_bps: 2500 })).event.tax_rate_bps, 2500);
    for (const bps of [-1, 2501, 0.5, "0"]) {
      expectError(await patchEvent(w.owner.token, w.org.id, w.event.id, { tax_rate_bps: bps }), 400, "validation_error");
    }
    const read = expectOk(await api<EventBody>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token }));
    assert.equal(read.event.tax_rate_bps, 2500);
  });
});

describe("what a ticket costs", () => {
  test("C-752 C-753 C-754 C-756 C-757 each ticket carries price_paid_cents, fee_cents and tax_cents = round((price_paid + fee) × bps / 10,000)", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const o = await created(w.buyer.token, w.event.id, w.tt.id, 2);
    assert.equal(o.order.status, "pending");
    const m = moneyOf(o.order);
    assert.deepEqual(m, { subtotal: 2000, discount: 0, fees: 500, tax: 326, total: 2826 });
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    assert.equal(paid.tickets.length, 2);
    for (const t of paid.tickets) assert.deepEqual(ticketMoney(t), { paid: 1000, fee: 250, tax: 163, refunded: 0 });
    for (const t of (await myTickets(w.buyer.token)).filter((x) => x.event_id === w.event.id)) {
      assert.deepEqual(ticketMoney(t), { paid: 1000, fee: 250, tax: 163, refunded: 0 }, "the stored values are read back");
    }
  });

  test("C-757 C-756 tax rounds halves up and anything below a half down", async () => {
    const w = await world();
    const cases: [number, number, number][] = [
      [5, 0, 1000],
      [15, 0, 1000],
      [14, 0, 1000],
      [25, 0, 2500],
      [19, 0, 2500],
      [1, 1, 2500],
      [3, 0, 1],
      [4999, 1, 1],
      [5000, 0, 1],
    ];
    for (const [price, fee, bps] of cases) {
      const { event, tt } = await pricedEvent(w, bps, price, fee);
      const o = await created(w.buyer.token, event.id, tt.id);
      const want = taxOf(price + fee, bps);
      assert.equal(o.order.tax_cents, want, `price ${price}, fee ${fee}, ${bps} bp: tax ${want}`);
      assert.equal(o.order.total_cents, price + fee + want);
    }
    assert.deepEqual([taxOf(5, 1000), taxOf(15, 1000), taxOf(14, 1000), taxOf(25, 2500), taxOf(19, 2500), taxOf(2, 2500)], [1, 2, 1, 6, 5, 1]);
  });

  test("C-758 C-753 a percent code discounts floor(price × value / 100) per ticket, and tax is on the discounted price", async () => {
    const w = await pricedWorld({ price: 999, bps: 1000 });
    const p = await promo(w, { discount_type: "percent", discount_value: 15 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }], p.code), 201);
    assert.deepEqual(moneyOf(o.order), { subtotal: 2997, discount: 447, fees: 0, tax: 255, total: 2805 });
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    for (const t of paid.tickets) assert.deepEqual(ticketMoney(t), { paid: 850, fee: 0, tax: 85, refunded: 0 });
  });

  test("C-758 a 1 percent code on a price under 100 cents discounts nothing; 100 percent discounts the whole price", async () => {
    const w = await pricedWorld({ price: 99 });
    const one = await promo(w, { discount_type: "percent", discount_value: 1 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], one.code), 201);
    assert.equal(o.order.discount_cents, 0);
    assert.equal(o.order.total_cents, 99);
    const other = await register();
    const all = await promo(w, { discount_type: "percent", discount_value: 100 });
    const free = expectOk(await orderWith(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], all.code), 201);
    assert.equal(free.order.discount_cents, 99);
    assert.equal(free.order.total_cents, 0);
  });

  test("C-759 C-753 an amount code takes min(value, price) off each ticket", async () => {
    const w = await pricedWorld({ price: 2500 });
    const small = await promo(w, { discount_type: "amount", discount_value: 300 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], small.code), 201);
    assert.deepEqual(moneyOf(o.order), { subtotal: 5000, discount: 600, fees: 0, tax: 0, total: 4400 });
    const other = await register();
    const big = await promo(w, { discount_type: "amount", discount_value: 2501 });
    const capped = expectOk(await orderWith(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], big.code), 201);
    assert.deepEqual(moneyOf(capped.order), { subtotal: 5000, discount: 5000, fees: 0, tax: 0, total: 0 });
    for (const t of capped.tickets) assert.equal(ticketMoney(t).paid, 0);
  });

  test("C-755 C-754 a promo code never discounts the fee", async () => {
    const w = await pricedWorld({ price: 1000, fee: 300, bps: 1000 });
    const p = await promo(w, { discount_type: "percent", discount_value: 100 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], p.code), 201);
    assert.deepEqual(moneyOf(o.order), { subtotal: 1000, discount: 1000, fees: 300, tax: 30, total: 330 });
    assert.equal(o.order.status, "pending", "an order whose fee remains is not free");
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    for (const t of paid.tickets) assert.deepEqual(ticketMoney(t), { paid: 0, fee: 300, tax: 30, refunded: 0 });
    const other = await register();
    const amount = await promo(w, { discount_type: "amount", discount_value: 100_000 });
    const o2 = expectOk(await orderWith(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], amount.code), 201);
    assert.equal(o2.order.discount_cents, 1000, "an amount larger than price plus fee still stops at the price");
    assert.equal(o2.order.fees_cents, 300);
  });

  test("C-760 a code limited to some ticket types discounts only tickets of those types", async () => {
    const w = await pricedWorld({ price: 1000 });
    const vip = expectOk(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody({ price_cents: 4000 })), 201).ticket_type;
    const p = await promo(w, { discount_type: "percent", discount_value: 50, ticket_type_ids: [w.tt.id] });
    const o = await buy(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 1 },
      { ticket_type_id: vip.id, quantity: 1 },
    ], p.code);
    assert.deepEqual(moneyOf(o.order), { subtotal: 5000, discount: 500, fees: 0, tax: 0, total: 4500 });
    const ga = o.tickets.find((t) => t.ticket_type_id === w.tt.id);
    const v = o.tickets.find((t) => t.ticket_type_id === vip.id);
    assert.ok(ga && v);
    assert.equal(ticketMoney(ga).paid, 500);
    assert.equal(ticketMoney(v).paid, 4000);
  });

  test("C-761 C-762 C-763 an order's subtotal, discount, fees, tax and total are each the sum over its tickets, and total = subtotal - discount + fees + tax", async () => {
    const w = await pricedWorld({ price: 1999, fee: 175, bps: 825 });
    const vip = expectOk(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody({ price_cents: 5050, fee_cents: 333 })), 201).ticket_type;
    const p = await promo(w, { discount_type: "percent", discount_value: 33 });
    const o = await buy(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 3 },
      { ticket_type_id: vip.id, quantity: 2 },
    ], p.code);
    const m = moneyOf(o.order);
    assert.equal(m.total, m.subtotal - m.discount + m.fees + m.tax);
    assert.equal(m.subtotal, 3 * 1999 + 2 * 5050);
    const money = o.tickets.map(ticketMoney);
    const sum = (f: (x: ReturnType<typeof ticketMoney>) => number) => money.reduce((s, x) => s + f(x), 0);
    assert.equal(m.discount, m.subtotal - sum((x) => x.paid));
    assert.equal(m.fees, sum((x) => x.fee));
    assert.equal(m.tax, sum((x) => x.tax));
    assert.equal(m.fees, 3 * 175 + 2 * 333);
    for (const x of money) assert.equal(x.tax, taxOf(x.paid + x.fee, 825));
    const read = await getOrder(w.buyer.token, o.order.id);
    assert.deepEqual(moneyOf(read.order), m, "the order read back has the same money");
    const mine = (await myOrders(w.buyer.token)).find((x) => x.id === o.order.id);
    assert.ok(mine);
    assert.deepEqual(moneyOf(mine), m, "my orders lists the same money");
  });

  test("C-761 C-762 an order with no fee, tax or code has discount, fees and tax 0 and total = subtotal", async () => {
    const w = await world({ tt: { price_cents: 1234 } });
    const o = await created(w.buyer.token, w.event.id, w.tt.id, 3);
    assert.deepEqual(moneyOf(o.order), { subtotal: 3702, discount: 0, fees: 0, tax: 0, total: 3702 });
    assert.equal(o.order.promo_code, null);
  });
});

describe("free orders", () => {
  test("C-766 C-764 a fully discounted order (total 0) is created paid, with its tickets", async () => {
    const w = await pricedWorld({ price: 1500, bps: 1300 });
    const p = await promo(w, { discount_type: "percent", discount_value: 100 });
    const o = expectOk(await orderWith(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], p.code), 201);
    assert.equal(o.order.total_cents, 0);
    assert.equal(o.order.status, "paid");
    assert.equal(o.tickets.length, 2);
    for (const t of o.tickets) assert.equal(t.status, "valid");
    expectError(await payReq(w.buyer.token, o.order.id), 409, "invalid_order_state");
  });

  test("C-767 C-764 an order of a price-0 ticket type with a fee is pending, and paying it charges the fee and its tax", async () => {
    const w = await pricedWorld({ price: 0, fee: 200, bps: 1000 });
    const o = await created(w.buyer.token, w.event.id, w.tt.id, 2);
    assert.equal(o.order.status, "pending");
    assert.deepEqual(moneyOf(o.order), { subtotal: 0, discount: 0, fees: 400, tax: 40, total: 440 });
    const paid = expectOk(await payReq(w.buyer.token, o.order.id));
    assert.equal(paid.order.status, "paid");
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items.map((e) => [e.type, e.amount_cents]), [["payment", 440]]);
  });

  test("C-764 an order of price 0 and fee 0 is paid at once, whatever the event's tax rate", async () => {
    const w = await pricedWorld({ price: 0, fee: 0, bps: 2500 });
    const o = await created(w.buyer.token, w.event.id, w.tt.id, 1);
    assert.equal(o.order.status, "paid");
    assert.deepEqual(moneyOf(o.order), { subtotal: 0, discount: 0, fees: 0, tax: 0, total: 0 });
  });

  test("C-764 C-767 a waitlist promotion of a price-0 ticket type with a fee is a pending order for the fee and its tax", async () => {
    const w = await pricedWorld({ price: 0, fee: 200, bps: 1000, quantity: 1 });
    const holder = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const waiter = await register();
    expectOk(await join(waiter.token, w.event.id, w.tt.id), 201);
    const t0 = holder.tickets[0];
    assert.ok(t0);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/orders/${holder.order.id}/refunds`, { token: w.owner.token, idem: `k-${t0.id}`, body: { ticket_ids: [t0.id] } }), 201);
    const promoted = await promotedFor(waiter.token, w.event.id);
    assert.equal(promoted.status, "pending");
    assert.equal(promoted.total_cents, 220);
    assert.equal(promoted.fees_cents, 200);
    assert.equal(promoted.tax_cents, 20);
  });

  test("C-765 C-764 a waitlist promotion of a price-0, fee-0 ticket type is paid with its ticket and no ledger entry, even with a tax rate", async () => {
    const w = await pricedWorld({ price: 0, fee: 0, bps: 1300, quantity: 1 });
    const holder = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const waiter = await register();
    expectOk(await join(waiter.token, w.event.id, w.tt.id), 201);
    const t0 = holder.tickets[0];
    assert.ok(t0);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/orders/${holder.order.id}/refunds`, { token: w.owner.token, idem: `k-${t0.id}`, body: { ticket_ids: [t0.id] } }), 201);
    const promoted = await promotedFor(waiter.token, w.event.id);
    assert.equal(promoted.status, "paid");
    assert.equal(promoted.total_cents, 0);
    const tickets = (await myTickets(waiter.token)).filter((t) => t.event_id === w.event.id);
    assert.equal(tickets.length, 1);
    assert.equal(tickets[0]?.status, "valid");
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.order_id === promoted.id).length, 0);
  });
});

describe("prices are fixed at creation", () => {
  test("C-768 C-752 changing a ticket type's price or fee, or the event's tax rate, never changes existing orders", async () => {
    const w = await pricedWorld({ price: 1000, fee: 100, bps: 1000 });
    const paid = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const other = await register();
    const pending = await created(other.token, w.event.id, w.tt.id, 1);
    const want = { subtotal: 1000, discount: 0, fees: 100, tax: 110, total: 1210 };
    assert.deepEqual(moneyOf(paid.order), want);
    assert.deepEqual(moneyOf(pending.order), want);
    expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { price_cents: 5000, fee_cents: 900 }));
    expectOk(await patchEvent(w.owner.token, w.org.id, w.event.id, { tax_rate_bps: 2500 }));
    assert.deepEqual(moneyOf((await getOrder(w.buyer.token, paid.order.id)).order), want, "a paid order keeps its money");
    const later = expectOk(await payReq(other.token, pending.order.id));
    assert.deepEqual(moneyOf(later.order), want, "a pending order is paid at the price it was created with");
    for (const t of later.tickets) assert.deepEqual(ticketMoney(t), { paid: 1000, fee: 100, tax: 110, refunded: 0 });
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items.map((e) => e.amount_cents), [1210, 1210]);
    const third = await register();
    const fresh = await created(third.token, w.event.id, w.tt.id, 1);
    assert.deepEqual(moneyOf(fresh.order), { subtotal: 5000, discount: 0, fees: 900, tax: 1475, total: 7375 }, "a new order uses the new values");
  });
});

describe("public prices", () => {
  test("C-769 C-770 the public event carries tax_rate_bps and its public ticket types carry fee_cents", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const body = expectOk(await api<EventBody>("GET", `/api/events/${w.event.id}`));
    assert.equal(body.event.tax_rate_bps, 1300);
    const tt = body.ticket_types.find((t) => t.id === w.tt.id);
    assert.ok(tt, "the public event lists its ticket type");
    assert.equal(tt.fee_cents, 250);
    assert.equal(tt.price_cents, 1000);
  });

  test("C-769 C-770 with no fee or tax set, the public event shows tax_rate_bps 0 and fee_cents 0", async () => {
    const w = await world();
    const body = expectOk(await api<EventBody>("GET", `/api/events/${w.event.id}`));
    assert.equal(body.event.tax_rate_bps, 0);
    assert.equal(body.ticket_types.find((t) => t.id === w.tt.id)?.fee_cents, 0);
  });
});

describe("CSV import", () => {
  test("C-771 tickets issued by CSV import cost nothing: price paid, fee and tax are 0, and the ledger is untouched", async () => {
    const w = await pricedWorld({ price: 1000, fee: 250, bps: 1300 });
    const guest = await register();
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[guest.email, "Guest", w.tt.name]])));
    assert.equal(res.imported, 1);
    const tickets = (await myTickets(guest.token)).filter((t) => t.event_id === w.event.id);
    assert.equal(tickets.length, 1);
    const t = tickets[0];
    assert.ok(t);
    assert.deepEqual(ticketMoney(t), { paid: 0, fee: 0, tax: 0, refunded: 0 });
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items, []);
    assert.equal(l.summary.fees_cents, 0);
    assert.equal(l.summary.tax_cents, 0);
  });
});
