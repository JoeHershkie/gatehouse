import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectError, expectOk, sleep } from "./lib/http.ts";
import { CARD_OK, createTicketType, ledger, order, orderReq, pastLocal, refundReq, register, ticketType, world } from "./lib/fixtures.ts";
import type { Order } from "./lib/fixtures.ts";
import { cancelOrder, join, leave, myPosition, myTickets, ordersFor, soldOutWorld } from "./lib/money.ts";
import { WEBHOOKS_SKIP, pathOf, startReceiver } from "./lib/webhooks.ts";

const GHOST = "00000000-0000-4000-8000-000000000000";

function holdMs(o: Order): number {
  return Date.parse(o.expires_at ?? "") - Date.parse(o.created_at);
}

async function promotedOrder(token: string, eventId: string): Promise<Order> {
  return eventually("a promoted order", async () => (await ordersFor(token, eventId))[0], 10_000);
}

describe("waitlist joining", () => {
  test("C-370 C-374 C-407 C-112 joining a sold-out ticket type returns 201 {position: 1} and waitlist/me returns it", async () => {
    const w = await soldOutWorld(1, 0);
    const a = await register();
    const res = await join(a.token, w.event.id, w.tt.id);
    assert.deepEqual(expectOk(res, 201), { position: 1 });
    assert.deepEqual(expectOk(await myPosition(a.token, w.event.id, w.tt.id)), { position: 1 });
  });

  test("C-408 positions are first come, first served", async () => {
    const w = await soldOutWorld(2, 3);
    for (const [i, a] of w.waiters.entries()) {
      assert.equal(expectOk(await myPosition(a.token, w.event.id, w.tt.id)).position, i + 1);
    }
    const late = await register();
    assert.equal(expectOk(await join(late.token, w.event.id, w.tt.id), 201).position, 4);
  });

  test("C-408 each ticket type has its own line", async () => {
    const w = await soldOutWorld(1, 2);
    const tt2 = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 1 });
    await order(w.buyer.token, w.event.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);
    const second = w.waiters[1];
    assert.ok(second);
    assert.equal(expectOk(await join(second.token, w.event.id, tt2.id), 201).position, 1);
    assert.equal(expectOk(await myPosition(second.token, w.event.id, w.tt.id)).position, 2);
  });

  test("C-405 C-078 joining while remaining is above 0 is 409 not_sold_out", async () => {
    const w = await world({ tt: { quantity: 2 } });
    await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const a = await register();
    expectError(await join(a.token, w.event.id, w.tt.id), 409, "not_sold_out");
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
  });

  test("C-405 a ticket type with nothing sold is 409 not_sold_out", async () => {
    const w = await world();
    expectError(await join(w.buyer.token, w.event.id, w.tt.id), 409, "not_sold_out");
  });

  test("C-405 units held by pending orders count as sold out", async () => {
    const w = await soldOutWorld(3, 0);
    assert.equal(w.holder.order.status, "pending");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
    expectOk(await join(w.staff.token, w.event.id, w.tt.id), 201);
  });

  test("C-406 C-079 joining twice is 409 already_on_waitlist and keeps the position", async () => {
    const w = await soldOutWorld(1, 2);
    const first = w.waiters[0];
    assert.ok(first);
    expectError(await join(first.token, w.event.id, w.tt.id), 409, "already_on_waitlist");
    assert.equal(expectOk(await myPosition(first.token, w.event.id, w.tt.id)).position, 1);
    const late = await register();
    assert.equal(expectOk(await join(late.token, w.event.id, w.tt.id), 201).position, 3);
  });

  test("C-403 a draft event is 404", async () => {
    const w = await world({ publish: false });
    expectError(await join(w.buyer.token, w.event.id, w.tt.id), 404, "not_found");
  });

  test("C-403 a cancelled event is 404", async () => {
    const w = await soldOutWorld(1, 0);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    const a = await register();
    expectError(await join(a.token, w.event.id, w.tt.id), 404, "not_found");
  });

  test("C-403 an unknown event or ticket type is 404", async () => {
    const w = await soldOutWorld(1, 0);
    const a = await register();
    expectError(await join(a.token, GHOST, w.tt.id), 404, "not_found");
    expectError(await join(a.token, w.event.id, GHOST), 404, "not_found");
    const other = await soldOutWorld(1, 0);
    expectError(await join(a.token, w.event.id, other.tt.id), 404, "not_found");
  });

  test("C-404 C-073 an event that has started is 409 sales_closed", async () => {
    const w = await soldOutWorld(1, 0);
    expectOk(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { starts_at_local: pastLocal(1) } }));
    const a = await register();
    expectError(await join(a.token, w.event.id, w.tt.id), 409, "sales_closed");
  });

  test("C-371 C-373 C-376 the waitlist routes need a token: 401", async () => {
    const w = await soldOutWorld(1, 0);
    const p = `/api/events/${w.event.id}/ticket-types/${w.tt.id}/waitlist`;
    expectError(await api("POST", p), 401, "unauthenticated");
    expectError(await api("DELETE", p), 401, "unauthenticated");
    expectError(await api("GET", `${p}/me`), 401, "unauthenticated");
    expectError(await api("POST", p, { token: "bogus" }), 401, "unauthenticated");
  });

  test("C-370 owners and staff of the org may join too", async () => {
    const w = await soldOutWorld(1, 0);
    assert.equal(expectOk(await join(w.owner.token, w.event.id, w.tt.id), 201).position, 1);
    assert.equal(expectOk(await join(w.staff.token, w.event.id, w.tt.id), 201).position, 2);
  });
});

describe("waitlist leaving", () => {
  test("C-372 C-409 leaving returns 204 and everyone behind moves up", async () => {
    const w = await soldOutWorld(1, 3);
    const [a, b, c] = w.waiters;
    assert.ok(a && b && c);
    const res = await leave(a.token, w.event.id, w.tt.id);
    assert.equal(res.status, 204, `${res.req}: ${res.status} ${res.text}`);
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
    assert.equal(expectOk(await myPosition(b.token, w.event.id, w.tt.id)).position, 1);
    assert.equal(expectOk(await myPosition(c.token, w.event.id, w.tt.id)).position, 2);
  });

  test("C-409 leaving from the middle moves only those behind", async () => {
    const w = await soldOutWorld(1, 3);
    const [a, b, c] = w.waiters;
    assert.ok(a && b && c);
    assert.equal((await leave(b.token, w.event.id, w.tt.id)).status, 204);
    assert.equal(expectOk(await myPosition(a.token, w.event.id, w.tt.id)).position, 1);
    assert.equal(expectOk(await myPosition(c.token, w.event.id, w.tt.id)).position, 2);
    assert.equal(expectOk(await join(b.token, w.event.id, w.tt.id), 201).position, 3);
  });

  test("C-411 leaving without being on the list is 404", async () => {
    const w = await soldOutWorld(1, 1);
    const a = await register();
    expectError(await leave(a.token, w.event.id, w.tt.id), 404, "not_found");
    const first = w.waiters[0];
    assert.ok(first);
    assert.equal((await leave(first.token, w.event.id, w.tt.id)).status, 204);
    expectError(await leave(first.token, w.event.id, w.tt.id), 404, "not_found");
  });

  test("C-375 waitlist/me is 404 when not on the list", async () => {
    const w = await soldOutWorld(1, 0);
    const a = await register();
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
  });
});

describe("waitlist promotion", () => {
  test("C-412 C-415 C-417 C-410 cancelling a pending order promotes the first in line to a pending order for 1 ticket", async () => {
    const w = await soldOutWorld(2, 3);
    const [a, b, c] = w.waiters;
    assert.ok(a && b && c);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const got = await eventually("two promotions", async () => {
      const [oa, ob] = await Promise.all([ordersFor(a.token, w.event.id), ordersFor(b.token, w.event.id)]);
      return oa.length && ob.length ? { oa, ob } : undefined;
    });
    for (const list of [got.oa, got.ob]) {
      assert.equal(list.length, 1);
      const o = list[0];
      assert.ok(o);
      assert.equal(o.status, "pending");
      assert.deepEqual(o.items.map((i) => [i.ticket_type_id, i.quantity]), [[w.tt.id, 1]]);
    }
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
    expectError(await myPosition(b.token, w.event.id, w.tt.id), 404, "not_found");
    assert.equal(expectOk(await myPosition(c.token, w.event.id, w.tt.id)).position, 1);
    assert.equal((await ordersFor(c.token, w.event.id)).length, 0);
  });

  test("C-416 a promoted order holds its ticket for ORDER_HOLD_SECONDS", async () => {
    const w = await soldOutWorld(1, 1);
    const a = w.waiters[0];
    assert.ok(a);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const promoted = await promotedOrder(a.token, w.event.id);
    assert.ok(promoted.expires_at, "a pending promoted order has expires_at");
    assert.ok(Math.abs(holdMs(promoted) - holdMs(w.holder.order)) <= 2000, `hold ${holdMs(promoted)} vs ${holdMs(w.holder.order)}`);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
  });

  test("C-416 the promoted buyer can pay their order and gets one ticket", async () => {
    const w = await soldOutWorld(1, 1);
    const a = w.waiters[0];
    assert.ok(a);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const promoted = await promotedOrder(a.token, w.event.id);
    const paid = expectOk(await api<{ order: Order; tickets: unknown[] }>("POST", `/api/orders/${promoted.id}/pay`, { token: a.token, body: { card_number: CARD_OK } }));
    assert.equal(paid.order.status, "paid");
    assert.equal(paid.tickets.length, 1);
    assert.equal(paid.order.total_cents, w.tt.price_cents);
  });

  test("C-414 C-417 C-375 a refund promotes the first in line, who is then off the list", async () => {
    const w = await soldOutWorld(2, 2, { pay: true });
    const [a, b] = w.waiters;
    assert.ok(a && b);
    const t0 = w.holder.tickets[0];
    assert.ok(t0);
    expectOk(await refundReq(w.owner.token, w.org.id, w.holder.order.id, [t0.id]), 201);
    const promoted = await promotedOrder(a.token, w.event.id);
    assert.equal(promoted.status, "pending");
    assert.deepEqual(promoted.items.map((i) => i.quantity), [1]);
    assert.equal(expectOk(await myPosition(b.token, w.event.id, w.tt.id)).position, 1);
    assert.equal((await ordersFor(b.token, w.event.id)).length, 0);
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
    expectError(await leave(a.token, w.event.id, w.tt.id), 404, "not_found");
  });

  test("C-418 C-501 a promotion fires waitlist.promoted with the promoted order", { skip: WEBHOOKS_SKIP }, async () => {
    const rx = await startReceiver();
    try {
      const w = await soldOutWorld(1, 1);
      const a = w.waiters[0];
      assert.ok(a);
      const url = rx.url();
      expectOk(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url, events: ["waitlist.promoted"] } }), 201);
      expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
      const promoted = await promotedOrder(a.token, w.event.id);
      const got = await rx.waitFor("waitlist.promoted", (all) => all.some((d) => d.path === pathOf(url)));
      const d = got.find((x) => x.path === pathOf(url));
      assert.ok(d);
      assert.equal(d.body.type, "waitlist.promoted");
      const o = d.body.data.order as { id?: string; user_id?: string } | undefined;
      assert.equal(o?.id, promoted.id);
      assert.equal(o?.user_id, a.user.id);
      await sleep(1500);
      assert.equal(rx.received.filter((x) => x.path === pathOf(url)).length, 1);
    } finally {
      await rx.close();
    }
  });

  test("C-764 C-765 a free ticket type (price 0, no fee) promotes to a paid order with its ticket and no ledger entry", async () => {
    const w = await soldOutWorld(1, 1, { price: 0 });
    assert.equal(w.holder.order.status, "paid");
    const a = w.waiters[0];
    assert.ok(a);
    const t0 = w.holder.tickets[0];
    assert.ok(t0);
    expectOk(await refundReq(w.owner.token, w.org.id, w.holder.order.id, [t0.id]), 201);
    const promoted = await promotedOrder(a.token, w.event.id);
    assert.equal(promoted.status, "paid");
    assert.equal(promoted.total_cents, 0);
    const tickets = (await myTickets(a.token)).filter((t) => t.event_id === w.event.id);
    assert.equal(tickets.length, 1);
    assert.equal(tickets[0]?.status, "valid");
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.type === "payment").length, 0);
    assert.equal(l.items.filter((e) => e.order_id === promoted.id).length, 0);
  });

  test("C-420 each released unit promotes one person", async () => {
    const w = await soldOutWorld(3, 4);
    const [a, b, c, d] = w.waiters;
    assert.ok(a && b && c && d);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    await eventually("three promotions", async () => {
      const lists = await Promise.all([a, b, c].map((x) => ordersFor(x.token, w.event.id)));
      return lists.every((l) => l.length === 1);
    });
    assert.equal(expectOk(await myPosition(d.token, w.event.id, w.tt.id)).position, 1);
    assert.equal((await ordersFor(d.token, w.event.id)).length, 0);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
  });

  test("C-422 C-410 when a promoted order is cancelled the next person is promoted", async () => {
    const w = await soldOutWorld(1, 3);
    const [a, b, c] = w.waiters;
    assert.ok(a && b && c);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const pa = await promotedOrder(a.token, w.event.id);
    assert.equal(expectOk(await myPosition(b.token, w.event.id, w.tt.id)).position, 1);
    expectOk(await cancelOrder(a.token, pa.id));
    const pb = await promotedOrder(b.token, w.event.id);
    assert.equal(pb.status, "pending");
    assert.equal(expectOk(await myPosition(c.token, w.event.id, w.tt.id)).position, 1);
    assert.equal((await ordersFor(a.token, w.event.id)).length, 1);
  });

  test("C-358 C-423 released inventory stays off public sale while someone waits", async () => {
    const w = await soldOutWorld(1, 1);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const a = w.waiters[0];
    assert.ok(a);
    await promotedOrder(a.token, w.event.id);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
    const late = await register();
    expectError(await orderReq(late.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 409, "sold_out");
  });

  test("C-423 units left after the waitlist empties go back on public sale", async () => {
    const w = await soldOutWorld(3, 1);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const a = w.waiters[0];
    assert.ok(a);
    await promotedOrder(a.token, w.event.id);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 2);
    const late = await register();
    expectOk(await orderReq(late.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]), 201);
  });

  test("C-423 C-422 a promoted order cancelled with nobody waiting returns its unit to public sale", async () => {
    const w = await soldOutWorld(1, 1);
    const a = w.waiters[0];
    assert.ok(a);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const pa = await promotedOrder(a.token, w.event.id);
    expectOk(await cancelOrder(a.token, pa.id));
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 1);
    const late = await register();
    expectOk(await orderReq(late.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
  });

  test("C-412 a waiter who left is not promoted", async () => {
    const w = await soldOutWorld(1, 2);
    const [a, b] = w.waiters;
    assert.ok(a && b);
    assert.equal((await leave(a.token, w.event.id, w.tt.id)).status, 204);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    await promotedOrder(b.token, w.event.id);
    assert.equal((await ordersFor(a.token, w.event.id)).length, 0);
  });

  test("C-281 cancelling the event clears the waitlist", async () => {
    const w = await soldOutWorld(1, 2);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    for (const a of w.waiters) {
      const res = await myPosition(a.token, w.event.id, w.tt.id);
      expectError(res, 404, "not_found");
      assert.equal((await ordersFor(a.token, w.event.id)).length, 0);
    }
  });

  test("C-412 a released unit of a type nobody waits for does not promote waiters of another type", async () => {
    const w = await soldOutWorld(1, 1);
    const tt2 = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 1 });
    const other = await order(w.buyer.token, w.event.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);
    expectOk(await cancelOrder(w.buyer.token, other.order.id));
    await sleep(1500);
    const a = w.waiters[0];
    assert.ok(a);
    assert.equal((await ordersFor(a.token, w.event.id)).length, 0);
    assert.equal(expectOk(await myPosition(a.token, w.event.id, w.tt.id)).position, 1);
  });
});
