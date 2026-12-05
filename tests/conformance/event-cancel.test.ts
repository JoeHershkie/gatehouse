import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import {
  createEvent,
  createOrg,
  createTicketType,
  ledger,
  order,
  paidOrder,
  publish,
  register,
  ticketTypeBody,
  world,
} from "./lib/fixtures.ts";
import type { Event, Order, Ticket } from "./lib/fixtures.ts";
import { addWebhook, cancelEvent, eventPath, orderAs, patchEvent, patchTicketType, postTicketType, publishReq, utcLocal } from "./lib/events.ts";
import { pathOf, startReceiver, WEBHOOKS_SKIP } from "./lib/webhooks.ts";

async function checkIn(token: string, orgId: string, eventId: string, code: string): Promise<Ticket> {
  return expectOk(await api<{ ticket: Ticket }>("POST", eventPath(orgId, eventId, "/check-in"), { token, body: { code } })).ticket;
}

describe("cancelling events: who and what it returns", () => {
  test("C-225 C-226 C-122 the owner cancels an event: 200 {event} with status cancelled", async () => {
    const w = await world();
    const res = expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    assert.equal(res.event.id, w.event.id);
    assert.equal(res.event.status, "cancelled");
  });

  test("C-226 C-123 C-063 staff cancelling an event get 403 forbidden and the event stays published", async () => {
    const w = await world();
    expectError(await cancelEvent(w.staff.token, w.org.id, w.event.id), 403, "forbidden");
    expectOk(await api("GET", `/api/events/${w.event.id}`));
  });

  test("C-226 C-124 a non-member cancelling an event gets 404 and no token gets 401", async () => {
    const w = await world();
    expectError(await cancelEvent(w.buyer.token, w.org.id, w.event.id), 404, "not_found");
    expectError(await api("POST", eventPath(w.org.id, w.event.id, "/cancel")), 401, "unauthenticated");
    expectOk(await api("GET", `/api/events/${w.event.id}`));
  });

  test("C-225 cancelling an unknown event is 404", async () => {
    const w = await world();
    expectError(await cancelEvent(w.owner.token, w.org.id, "00000000-0000-4000-8000-000000000000"), 404, "not_found");
  });

  test("C-283 a draft event can be cancelled", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id);
    const res = expectOk(await cancelEvent(owner.token, org.id, ev.id));
    assert.equal(res.event.status, "cancelled");
  });

  test("C-284 an event that has already started can be cancelled", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id, { timezone: "UTC", starts_at_local: utcLocal(-3_600_000), ends_at_local: utcLocal(86_400_000) });
    await createTicketType(owner.token, org.id, ev.id);
    await publish(owner.token, org.id, ev.id);
    const res = expectOk(await cancelEvent(owner.token, org.id, ev.id));
    assert.equal(res.event.status, "cancelled");
  });

  test("C-284 an event that has already ended can be cancelled", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id, { timezone: "UTC", starts_at_local: utcLocal(-3 * 86_400_000), ends_at_local: utcLocal(-2 * 86_400_000) });
    const res = expectOk(await cancelEvent(owner.token, org.id, ev.id));
    assert.equal(res.event.status, "cancelled");
  });
});

describe("a cancelled event is frozen", () => {
  test("C-255 C-070 editing a cancelled event is 409 event_cancelled", async () => {
    const w = await world();
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await patchEvent(w.owner.token, w.org.id, w.event.id, { title: "after" }), 409, "event_cancelled");
    expectError(await patchEvent(w.staff.token, w.org.id, w.event.id, { description: "after" }), 409, "event_cancelled");
  });

  test("C-256 publishing a cancelled event is 409 event_cancelled", async () => {
    const w = await world();
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await publishReq(w.owner.token, w.org.id, w.event.id), 409, "event_cancelled");
  });

  test("C-256 C-283 publishing a cancelled draft is 409 event_cancelled", async () => {
    const w = await world({ publish: false });
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await publishReq(w.staff.token, w.org.id, w.event.id), 409, "event_cancelled");
  });

  test("C-257 cancelling a cancelled event is 409 event_cancelled", async () => {
    const w = await world();
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await cancelEvent(w.owner.token, w.org.id, w.event.id), 409, "event_cancelled");
  });

  test("C-258 adding a ticket type to a cancelled event is 409 event_cancelled", async () => {
    const w = await world();
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody()), 409, "event_cancelled");
  });

  test("C-259 editing a ticket type of a cancelled event is 409 event_cancelled", async () => {
    const w = await world();
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { price_cents: 1 }), 409, "event_cancelled");
  });

  test("C-255 C-054 an invalid edit of a cancelled event is 400 before 409", async () => {
    const w = await world();
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await patchEvent(w.owner.token, w.org.id, w.event.id, { timezone: "Nowhere/Land" }), 400, "validation_error");
  });

  test("C-285 C-148 cancelling is permanent: the event stays cancelled and there is no delete", async () => {
    const w = await world();
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await publishReq(w.owner.token, w.org.id, w.event.id), 409, "event_cancelled");
    expectError(await patchEvent(w.owner.token, w.org.id, w.event.id, { status: "published", title: "revive" }), 409, "event_cancelled");
    const del = await api("DELETE", eventPath(w.org.id, w.event.id), { token: w.owner.token });
    assert.ok(del.status >= 400 && del.status < 500, `DELETE event must not succeed, got ${del.status}`);
    const read = expectOk(await api<{ event: Event }>("GET", eventPath(w.org.id, w.event.id), { token: w.owner.token }));
    assert.equal(read.event.status, "cancelled");
    expectError(await api("GET", `/api/events/${w.event.id}`), 404, "not_found");
  });

  test("C-148 an event cannot be deleted", async () => {
    const w = await world();
    const del = await api("DELETE", eventPath(w.org.id, w.event.id), { token: w.owner.token });
    assert.ok(del.status >= 400 && del.status < 500, `DELETE event must not succeed, got ${del.status}`);
    expectOk(await api("GET", `/api/events/${w.event.id}`));
  });
});

describe("what cancelling does to orders, tickets, ledger and waitlist", () => {
  test("C-275 C-277 C-383 cancelling voids every valid paid ticket and the order ends refunded", async () => {
    const w = await world({ tt: { price_cents: 1500, quantity: 10 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    assert.equal(o.tickets.length, 3);
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const after = await orderAs(w.buyer.token, o.order.id);
    assert.equal(after.order.status, "refunded");
    assert.equal(after.tickets.length, 3);
    for (const t of after.tickets) assert.equal(t.status, "void");
  });

  test("C-276 C-277 checked-in tickets are voided and refunded too", async () => {
    const w = await world({ tt: { price_cents: 2000, quantity: 10 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const first = o.tickets[0];
    assert.ok(first?.code, "paid tickets carry a code");
    const checked = await checkIn(w.staff.token, w.org.id, w.event.id, first.code);
    assert.equal(checked.status, "checked_in");
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const after = await orderAs(w.buyer.token, o.order.id);
    for (const t of after.tickets) assert.equal(t.status, "void", `ticket ${t.id}`);
    assert.equal(after.order.status, "refunded");
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.refunded_cents, 4000);
  });

  test("C-278 C-781 one refund ledger entry per paid order, for the price of its voided tickets", async () => {
    const w = await world({ tt: { price_cents: 1000, quantity: 20 } });
    const second = await register();
    const o1 = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const o2 = await paidOrder(second.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const l = await ledger(w.owner.token, w.org.id);
    const refunds = l.items.filter((e) => e.type === "refund");
    assert.equal(refunds.length, 2, `one refund entry per paid order: ${JSON.stringify(l.items)}`);
    const byOrder = new Map(refunds.map((e) => [e.order_id, e.amount_cents]));
    assert.equal(byOrder.get(o1.order.id), 2000);
    assert.equal(byOrder.get(o2.order.id), 3000);
    assert.equal(l.summary.gross_cents, 5000);
    assert.equal(l.summary.refunded_cents, 5000);
    assert.equal(l.summary.net_cents, 0);
  });

  test("C-278 C-781 a partially refunded order is refunded only for its remaining tickets", async () => {
    const w = await world({ tt: { price_cents: 1000, quantity: 20 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const firstId = o.tickets[0]?.id ?? "";
    expectOk(
      await api("POST", `/api/orgs/${w.org.id}/orders/${o.order.id}/refunds`, {
        token: w.owner.token,
        idem: `k-${firstId}`,
        body: { ticket_ids: [firstId] },
      }),
      201,
    );
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const l = await ledger(w.owner.token, w.org.id);
    const refunds = l.items.filter((e) => e.type === "refund").map((e) => e.amount_cents).sort((a, b) => a - b);
    assert.deepEqual(refunds, [1000, 2000]);
    assert.equal(l.summary.refunded_cents, 3000);
    const after = await orderAs(w.buyer.token, o.order.id);
    assert.equal(after.order.status, "refunded");
  });

  test("C-275 C-277 free tickets are voided and no payment is refunded", async () => {
    const w = await world({ tt: { price_cents: 0, quantity: 10 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    assert.equal(o.order.status, "paid");
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const after = await orderAs(w.buyer.token, o.order.id);
    for (const t of after.tickets) assert.equal(t.status, "void");
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.gross_cents, 0);
    assert.equal(l.summary.refunded_cents, 0);
  });

  test("C-280 cancelling an event cancels its pending orders", async () => {
    const w = await world({ tt: { price_cents: 700, quantity: 10 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    assert.equal(o.order.status, "pending");
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const after = await orderAs(w.buyer.token, o.order.id);
    assert.equal(after.order.status, "cancelled");
    expectError(await api("POST", `/api/orders/${o.order.id}/pay`, { token: w.buyer.token, body: { card_number: "4242424242424242" } }), 409, "invalid_order_state");
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.length, 0);
  });

  test("C-280 C-277 the org order list shows the outcome for each order", async () => {
    const w = await world({ tt: { price_cents: 700, quantity: 10 } });
    const pending = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const list = expectOk(await api<Page<Order>>("GET", `/api/orgs/${w.org.id}/orders`, { token: w.owner.token }));
    const status = new Map(list.items.map((o) => [o.id, o.status]));
    assert.equal(status.get(pending.order.id), "cancelled");
    assert.equal(status.get(paid.order.id), "refunded");
  });

  test("C-281 cancelling an event clears its waitlist", async () => {
    const w = await world({ tt: { price_cents: 700, quantity: 1 } });
    const waiter = await register();
    await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const wl = `/api/events/${w.event.id}/ticket-types/${w.tt.id}/waitlist`;
    expectOk(await api("POST", wl, { token: waiter.token }), 201);
    expectOk(await api("GET", `${wl}/me`, { token: waiter.token }));
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await api("GET", `${wl}/me`, { token: waiter.token }), 404, "not_found");
    const mine = expectOk(await api<Page<Order>>("GET", "/api/me/orders", { token: waiter.token }));
    assert.deepEqual(mine.items, [], "nobody on the waitlist is promoted by the cancellation");
  });

  test("C-275 every ticket of a cancelled event is void in the attendee list", async () => {
    const w = await world({ tt: { price_cents: 300, quantity: 10 } });
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const list = expectOk(await api<Page<Ticket>>("GET", eventPath(w.org.id, w.event.id, "/attendees"), { token: w.owner.token }));
    assert.equal(list.items.length, 2);
    for (const t of list.items) assert.equal(t.status, "void");
  });

  test("C-275 a ticket that is already void stays void and is not refunded twice", async () => {
    const w = await world({ tt: { price_cents: 1000, quantity: 10 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const ids = o.tickets.map((t) => t.id);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/orders/${o.order.id}/refunds`, { token: w.owner.token, idem: `k-${ids.join("-")}`, body: { ticket_ids: ids } }), 201);
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.type === "refund").length, 1);
    assert.equal(l.summary.refunded_cents, 2000);
  });
});

describe("cancellation webhooks", () => {
  test("C-279 C-282 C-499 C-502 cancelling fires order.refunded per paid order, then event.cancelled", { skip: WEBHOOKS_SKIP }, async () => {
    const rx = await startReceiver();
    try {
      const w = await world({ tt: { price_cents: 1200, quantity: 10 } });
      const url = rx.url();
      await addWebhook(w.owner.token, w.org.id, url, ["order.refunded", "event.cancelled"]);
      const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
      expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
      const path = pathOf(url);
      const got = await rx.waitFor(
        "order.refunded and event.cancelled",
        (d) => d.some((x) => x.path === path && x.body.type === "order.refunded") && d.some((x) => x.path === path && x.body.type === "event.cancelled"),
      );
      const mine = got.filter((x) => x.path === path);
      const refunded = mine.filter((x) => x.body.type === "order.refunded");
      const cancelled = mine.filter((x) => x.body.type === "event.cancelled");
      assert.equal(new Set(refunded.map((x) => x.body.id)).size, 1, "one order.refunded for the one paid order");
      assert.equal(new Set(cancelled.map((x) => x.body.id)).size, 1, "one event.cancelled");
      const ro = (refunded[0]?.body.data as { order?: Order }).order;
      assert.equal(ro?.id, o.order.id);
      assert.equal(ro?.status, "refunded");
      const ce = (cancelled[0]?.body.data as { event?: Event }).event;
      assert.equal(ce?.id, w.event.id);
      assert.equal(ce?.status, "cancelled");
      const tRefund = Date.parse(refunded[0]?.body.created_at ?? "");
      const tCancel = Date.parse(cancelled[0]?.body.created_at ?? "");
      assert.ok(tCancel >= tRefund, "event.cancelled fires after the refunds");
    } finally {
      await rx.close();
    }
  });

  test("C-282 C-283 cancelling a draft fires event.cancelled and no order.refunded", { skip: WEBHOOKS_SKIP }, async () => {
    const rx = await startReceiver();
    try {
      const w = await world({ publish: false });
      const url = rx.url();
      await addWebhook(w.owner.token, w.org.id, url, ["order.refunded", "event.cancelled"]);
      expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
      const path = pathOf(url);
      await rx.waitFor("event.cancelled", (d) => d.some((x) => x.path === path && x.body.type === "event.cancelled"));
      assert.ok(!rx.received.some((x) => x.path === path && x.body.type === "order.refunded"));
    } finally {
      await rx.close();
    }
  });
});
