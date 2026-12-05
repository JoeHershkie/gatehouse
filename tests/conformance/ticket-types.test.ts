import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk } from "./lib/http.ts";
import {
  createEvent,
  createOrg,
  createTicketType,
  futureIso,
  order,
  orderReq,
  paidOrder,
  publish,
  register,
  ticketType,
  ticketTypeBody,
  world,
} from "./lib/fixtures.ts";
import { assertFields, eventPath, patchTicketType, postTicketType, sameInstant, TICKET_TYPE_FIELDS, utcLocal } from "./lib/events.ts";

const DAY = 86_400_000;

async function draftEvent() {
  const owner = await register();
  const org = await createOrg(owner.token);
  const event = await createEvent(owner.token, org.id);
  return { owner, org, event };
}

describe("creating ticket types", () => {
  test("C-227 C-228 C-108 POST ticket-types returns 201 {ticket_type} echoing every field", async () => {
    const { owner, org, event } = await draftEvent();
    const start = "2030-01-01T00:00:00.000Z";
    const end = "2031-05-01T00:00:00.000Z";
    const tt = expectOk(
      await postTicketType(owner.token, org.id, event.id, {
        name: "VIP",
        price_cents: 12345,
        quantity: 50,
        max_per_order: 4,
        sales_start: start,
        sales_end: end,
      }),
      201,
    ).ticket_type;
    assertFields(tt, TICKET_TYPE_FIELDS, "ticket_type");
    assert.equal(typeof tt.id, "string");
    assert.equal(tt.event_id, event.id);
    assert.equal(tt.name, "VIP");
    assert.equal(tt.price_cents, 12345);
    assert.equal(tt.quantity, 50);
    assert.equal(tt.max_per_order, 4);
    sameInstant(tt.sales_start, start, "sales_start");
    sameInstant(tt.sales_end, end, "sales_end");
  });

  test("C-229 C-119 C-120 owner and staff can add ticket types", async () => {
    const w = await world({ publish: false });
    expectOk(await postTicketType(w.owner.token, w.org.id, w.event.id, ticketTypeBody()), 201);
    expectOk(await postTicketType(w.staff.token, w.org.id, w.event.id, ticketTypeBody()), 201);
  });

  test("C-229 C-121 a non-member adding a ticket type gets 404 and no token gets 401", async () => {
    const w = await world({ publish: false });
    const stranger = await register();
    expectError(await postTicketType(stranger.token, w.org.id, w.event.id, ticketTypeBody()), 404, "not_found");
    expectError(await api("POST", eventPath(w.org.id, w.event.id, "/ticket-types"), { body: ticketTypeBody() }), 401, "unauthenticated");
  });

  test("C-228 missing required fields and wrong types are 400 validation_error", async () => {
    const { owner, org, event } = await draftEvent();
    for (const field of ["name", "price_cents", "quantity"]) {
      const body = ticketTypeBody();
      delete body[field];
      expectError(await postTicketType(owner.token, org.id, event.id, body), 400, "validation_error");
    }
    for (const bad of [{ name: 5 }, { name: null }, { quantity: "10" }, { max_per_order: "2" }, { sales_start: "tomorrow" }, { sales_end: 12 }]) {
      expectError(await postTicketType(owner.token, org.id, event.id, ticketTypeBody(bad)), 400, "validation_error");
    }
  });

  test("C-228 a ticket type on an unknown event is 404", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    expectError(await postTicketType(owner.token, org.id, "00000000-0000-4000-8000-000000000000", ticketTypeBody()), 404, "not_found");
  });
});

describe("ticket type limits", () => {
  test("C-262 price_cents must be an integer", async () => {
    const { owner, org, event } = await draftEvent();
    for (const price of [1.5, "100", null, true, 99.99]) {
      expectError(await postTicketType(owner.token, org.id, event.id, ticketTypeBody({ price_cents: price })), 400, "validation_error");
    }
  });

  test("C-263 price_cents accepts 0 and 100,000,000 and rejects -1 and 100,000,001", async () => {
    const { owner, org, event } = await draftEvent();
    for (const ok of [0, 1, 100_000_000]) {
      const tt = expectOk(await postTicketType(owner.token, org.id, event.id, ticketTypeBody({ price_cents: ok })), 201).ticket_type;
      assert.equal(tt.price_cents, ok);
    }
    for (const bad of [-1, 100_000_001, -100_000_000]) {
      expectError(await postTicketType(owner.token, org.id, event.id, ticketTypeBody({ price_cents: bad })), 400, "validation_error");
    }
  });

  test("C-263 C-264 C-265 PATCH applies the same ranges", async () => {
    const w = await world({ publish: false });
    for (const bad of [{ price_cents: -1 }, { price_cents: 100_000_001 }, { price_cents: 2.5 }, { quantity: 0 }, { quantity: 1_000_001 }, { max_per_order: 0 }, { max_per_order: 1001 }]) {
      expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, bad), 400, "validation_error");
    }
    const after = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.equal(after.price_cents, w.tt.price_cents);
    assert.equal(after.quantity, w.tt.quantity);
    assert.equal(after.max_per_order, w.tt.max_per_order);
    for (const ok of [{ price_cents: 0 }, { price_cents: 100_000_000 }, { quantity: 1 }, { quantity: 1_000_000 }, { max_per_order: 1 }, { max_per_order: 1000 }]) {
      const tt = expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, ok)).ticket_type;
      for (const [k, v] of Object.entries(ok)) assert.equal((tt as unknown as Record<string, unknown>)[k], v);
    }
  });

  test("C-264 quantity accepts 1 and 1,000,000 and rejects 0 and 1,000,001", async () => {
    const { owner, org, event } = await draftEvent();
    for (const ok of [1, 1_000_000]) {
      const tt = expectOk(await postTicketType(owner.token, org.id, event.id, ticketTypeBody({ quantity: ok })), 201).ticket_type;
      assert.equal(tt.quantity, ok);
      assert.equal(tt.remaining, ok);
    }
    for (const bad of [0, -1, 1_000_001, 2.5]) {
      expectError(await postTicketType(owner.token, org.id, event.id, ticketTypeBody({ quantity: bad })), 400, "validation_error");
    }
  });

  test("C-265 max_per_order accepts 1 and 1,000 and rejects 0 and 1,001", async () => {
    const { owner, org, event } = await draftEvent();
    for (const ok of [1, 1000]) {
      const tt = expectOk(await postTicketType(owner.token, org.id, event.id, ticketTypeBody({ max_per_order: ok })), 201).ticket_type;
      assert.equal(tt.max_per_order, ok);
    }
    for (const bad of [0, -5, 1001, 1.5]) {
      expectError(await postTicketType(owner.token, org.id, event.id, ticketTypeBody({ max_per_order: bad })), 400, "validation_error");
    }
  });

  test("C-266 max_per_order defaults to 10", async () => {
    const { owner, org, event } = await draftEvent();
    const tt = expectOk(await postTicketType(owner.token, org.id, event.id, { name: "Default", price_cents: 100, quantity: 50 }), 201).ticket_type;
    assert.equal(tt.max_per_order, 10);
  });
});

describe("sales window", () => {
  test("C-267 sales_start and sales_end come back as UTC timestamps", async () => {
    const { owner, org, event } = await draftEvent();
    const tt = await createTicketType(owner.token, org.id, event.id, { sales_start: "2030-02-03T04:05:06Z", sales_end: "2030-03-04T05:06:07Z" });
    expectIso(tt.sales_start, "sales_start");
    expectIso(tt.sales_end, "sales_end");
    sameInstant(tt.sales_start, "2030-02-03T04:05:06Z", "sales_start");
    sameInstant(tt.sales_end, "2030-03-04T05:06:07Z", "sales_end");
  });

  test("C-268 C-567 sales_start can be omitted and the ticket type is on sale now", async () => {
    const w = await world({ tt: { sales_end: futureIso(30 * DAY) } });
    assert.equal(w.tt.sales_start, null);
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
  });

  test("C-268 C-568 sales_end can be omitted and the ticket type stays on sale", async () => {
    const w = await world({ tt: { sales_start: futureIso(-DAY) } });
    assert.equal(w.tt.sales_end, null);
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
  });

  test("C-268 both bounds can be omitted, or sent as null", async () => {
    const { owner, org, event } = await draftEvent();
    const none = await createTicketType(owner.token, org.id, event.id);
    assert.equal(none.sales_start, null);
    assert.equal(none.sales_end, null);
    const nulls = await createTicketType(owner.token, org.id, event.id, { sales_start: null, sales_end: null });
    assert.equal(nulls.sales_start, null);
    assert.equal(nulls.sales_end, null);
  });

  test("C-269 C-270 without sales_end, sales close when the event starts", async () => {
    const owner = await register();
    const buyer = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id, { timezone: "UTC", starts_at_local: utcLocal(-2 * 3_600_000), ends_at_local: utcLocal(DAY) });
    const tt = await createTicketType(owner.token, org.id, ev.id);
    assert.equal(tt.sales_end, null);
    await publish(owner.token, org.id, ev.id);
    expectError(await orderReq(buyer.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  test("C-270 sales close when the event starts even if sales_end is later", async () => {
    const owner = await register();
    const buyer = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id, { timezone: "UTC", starts_at_local: utcLocal(-2 * 3_600_000), ends_at_local: utcLocal(DAY) });
    const tt = await createTicketType(owner.token, org.id, ev.id, { sales_start: futureIso(-3 * DAY), sales_end: futureIso(30 * DAY) });
    await publish(owner.token, org.id, ev.id);
    expectError(await orderReq(buyer.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  test("C-269 without sales_end an event that has not started is on sale", async () => {
    const owner = await register();
    const buyer = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id, { timezone: "UTC", starts_at_local: utcLocal(DAY), ends_at_local: utcLocal(2 * DAY) });
    const tt = await createTicketType(owner.token, org.id, ev.id);
    await publish(owner.token, org.id, ev.id);
    expectOk(await orderReq(buyer.token, ev.id, [{ ticket_type_id: tt.id, quantity: 1 }]), 201);
  });
});

describe("remaining", () => {
  test("C-271 a ticket type response includes remaining, equal to quantity when nothing is sold", async () => {
    const w = await world({ tt: { quantity: 7 } });
    assert.equal(w.tt.remaining, 7);
    const pub = expectOk(await api<{ ticket_types: { id: string; remaining: number }[] }>("GET", `/api/events/${w.event.id}`));
    assert.equal(pub.ticket_types[0]?.remaining, 7);
  });

  test("C-273 tickets held by a pending order are subtracted from remaining", async () => {
    const w = await world({ tt: { quantity: 10, price_cents: 500 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    assert.equal(o.order.status, "pending");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 7);
    const pub = expectOk(await api<{ ticket_types: { id: string; remaining: number }[] }>("GET", `/api/events/${w.event.id}`));
    assert.equal(pub.ticket_types.find((t) => t.id === w.tt.id)?.remaining, 7);
  });

  test("C-272 sold tickets are subtracted from remaining", async () => {
    const w = await world({ tt: { quantity: 10, price_cents: 500 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    assert.equal(o.order.status, "paid");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 8);
  });

  test("C-272 C-273 sold and held tickets are both subtracted and a cancelled order gives them back", async () => {
    const w = await world({ tt: { quantity: 10, price_cents: 500 } });
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const held = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 5);
    expectOk(await api("POST", `/api/orders/${held.order.id}/cancel`, { token: w.buyer.token }));
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 8);
  });

  test("C-272 free tickets count as sold", async () => {
    const w = await world({ tt: { quantity: 5, price_cents: 0 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    assert.equal(o.order.status, "paid");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 3);
  });
});

describe("lowering quantity", () => {
  test("C-274 C-071 lowering quantity below the number sold is 409 quantity_below_sold; down to it is allowed", async () => {
    const w = await world({ tt: { quantity: 10, price_cents: 500 } });
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 4 }]);
    expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: 3 }), 409, "quantity_below_sold");
    expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: 1 }), 409, "quantity_below_sold");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).quantity, 10);
    const at = expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: 4 })).ticket_type;
    assert.equal(at.quantity, 4);
    assert.equal(at.remaining, 0);
  });

  test("C-565 C-274 tickets held by pending orders count toward quantity_below_sold", async () => {
    const w = await world({ tt: { quantity: 10, price_cents: 500 } });
    await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: 4 }), 409, "quantity_below_sold");
    const at = expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: 5 })).ticket_type;
    assert.equal(at.quantity, 5);
    assert.equal(at.remaining, 0);
  });

  test("C-274 raising quantity raises remaining", async () => {
    const w = await world({ tt: { quantity: 3, price_cents: 500 } });
    await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const tt = expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: 8 })).ticket_type;
    assert.equal(tt.remaining, 5);
  });

  test("C-274 C-054 an out-of-range quantity is 400 even when it is also below sold", async () => {
    const w = await world({ tt: { quantity: 10, price_cents: 500 } });
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { quantity: 0 }), 400, "validation_error");
  });
});

describe("editing ticket types", () => {
  test("C-230 C-231 PATCH accepts each create field and returns 200 {ticket_type}", async () => {
    const w = await world({ publish: false });
    const patches: Record<string, unknown>[] = [
      { name: "Renamed" },
      { price_cents: 999 },
      { quantity: 42 },
      { max_per_order: 3 },
      { sales_start: "2030-01-01T00:00:00.000Z" },
      { sales_end: "2031-01-01T00:00:00.000Z" },
    ];
    for (const p of patches) {
      const tt = expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, p)).ticket_type;
      for (const [k, v] of Object.entries(p)) {
        if (k.startsWith("sales_")) sameInstant((tt as unknown as Record<string, unknown>)[k], v as string, k);
        else assert.equal((tt as unknown as Record<string, unknown>)[k], v, `PATCH ${k}`);
      }
    }
    const read = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.equal(read.name, "Renamed");
    assert.equal(read.price_cents, 999);
    assert.equal(read.quantity, 42);
    assert.equal(read.max_per_order, 3);
  });

  test("C-251 PATCH on a ticket type changes only the fields sent", async () => {
    const w = await world({ tt: { max_per_order: 5, sales_end: "2031-01-01T00:00:00.000Z" } });
    const before = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    const after = expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { name: "Only the name" })).ticket_type;
    assert.equal(after.name, "Only the name");
    for (const f of ["price_cents", "quantity", "max_per_order", "sales_start", "sales_end", "remaining", "event_id", "created_at"]) {
      assert.deepEqual((after as unknown as Record<string, unknown>)[f], (before as unknown as Record<string, unknown>)[f], `field ${f} changed`);
    }
  });

  test("C-232 C-120 staff can edit a ticket type", async () => {
    const w = await world();
    const tt = expectOk(await patchTicketType(w.staff.token, w.org.id, w.event.id, w.tt.id, { name: "Staff edit" })).ticket_type;
    assert.equal(tt.name, "Staff edit");
  });

  test("C-232 C-121 a non-member editing a ticket type gets 404 and nothing changes", async () => {
    const w = await world();
    const stranger = await register();
    expectError(await patchTicketType(stranger.token, w.org.id, w.event.id, w.tt.id, { price_cents: 1 }), 404, "not_found");
    expectError(await api("PATCH", eventPath(w.org.id, w.event.id, `/ticket-types/${w.tt.id}`), { body: { price_cents: 1 } }), 401, "unauthenticated");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).price_cents, w.tt.price_cents);
  });

  test("C-230 an unknown ticket type, or one of another event, is 404", async () => {
    const w = await world();
    const other = await createEvent(w.owner.token, w.org.id);
    expectError(await patchTicketType(w.owner.token, w.org.id, w.event.id, "00000000-0000-4000-8000-000000000000", { name: "x" }), 404, "not_found");
    expectError(await patchTicketType(w.owner.token, w.org.id, other.id, w.tt.id, { name: "x" }), 404, "not_found");
  });
});
