import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk } from "./lib/http.ts";
import { createEvent, createTicketType, futureIso, key, order, orderReq, pastLocal, payReq, publish, world } from "./lib/fixtures.ts";
import { HOLD_SECONDS, myOrders, orgLedger, postOrder, remaining } from "./lib/orders.ts";

const STATUSES = ["pending", "paid", "cancelled", "expired", "partially_refunded", "refunded"];
const GHOST = "00000000-0000-4000-8000-000000000000";

describe("creating an order", () => {
  test("C-287 C-288 C-289 C-109 C-308 C-309 an order for a published event returns 201 {order, tickets} with the order's fields", async () => {
    const w = await world({ tt: { price_cents: 2500, quantity: 10 } });
    const res = await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const body = expectOk(res, 201);
    const o = body.order;
    assert.equal(typeof o.id, "string");
    assert.equal(o.user_id, w.buyer.user.id);
    assert.equal(o.event_id, w.event.id);
    assert.equal(o.status, "pending");
    assert.ok(STATUSES.includes(o.status));
    assert.equal(o.total_cents, 5000);
    assert.ok(Number.isInteger(o.total_cents));
    assert.ok(Array.isArray(o.items), "order.items is an array");
    const line = o.items.find((i) => i.ticket_type_id === w.tt.id);
    assert.ok(line, "the order lists its ticket type");
    assert.equal(line.quantity, 2);
    expectIso(o.expires_at, "order.expires_at");
    expectIso(o.created_at, "order.created_at");
    assert.ok(Array.isArray(body.tickets), "tickets is an array");
    assert.equal(body.tickets.length, 0, "a pending order has no tickets until it is paid");
  });

  test("C-322 C-323 a pending order returns expires_at about ORDER_HOLD_SECONDS after it was created and holds its units", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const before = Date.now();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    expectIso(o.order.expires_at, "order.expires_at");
    const exp = Date.parse(o.order.expires_at ?? "");
    const created = Date.parse(o.order.created_at);
    assert.ok(Math.abs(exp - created - HOLD_SECONDS * 1000) <= 5000, `expires_at ${o.order.expires_at} is not ${HOLD_SECONDS}s after created_at ${o.order.created_at}`);
    assert.ok(Math.abs(exp - before - HOLD_SECONDS * 1000) <= 5000, `expires_at ${o.order.expires_at} is not ${HOLD_SECONDS}s from now`);
    assert.equal(await remaining(w), 7);
  });

  test("C-310 an order for a draft event is 404", async () => {
    const w = await world({ publish: false });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 404, "not_found");
  });

  test("C-311 an order for a cancelled event is 404", async () => {
    const w = await world();
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 404, "not_found");
  });

  test("C-312 an order for an unknown event is 404", async () => {
    const w = await world();
    expectError(await orderReq(w.buyer.token, GHOST, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 404, "not_found");
    expectError(await orderReq(w.buyer.token, "not-an-id", [{ ticket_type_id: w.tt.id, quantity: 1 }]), 404, "not_found");
  });

  test("C-313 C-314 C-315 C-072 an order where one line cannot be filled is 409 sold_out and holds nothing", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const small = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 2 });
    const res = await orderReq(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 3 },
      { ticket_type_id: small.id, quantity: 3 },
    ]);
    expectError(res, 409, "sold_out");
    assert.equal(await remaining(w), 10, "the line that could be filled holds nothing");
    assert.equal(await remaining(w, small.id), 2);
    assert.equal((await myOrders(w.buyer.token)).length, 0, "no order was created");
  });

  test("C-314 ordering exactly the remaining units succeeds and one more is 409 sold_out", async () => {
    const w = await world({ tt: { quantity: 5 } });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 6 }]), 409, "sold_out");
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 5 }]), 201);
    assert.equal(await remaining(w), 0);
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 409, "sold_out");
  });

  test("C-570 lines for one ticket type are summed against remaining", async () => {
    const w = await world({ tt: { quantity: 5 } });
    expectError(
      await orderReq(w.buyer.token, w.event.id, [
        { ticket_type_id: w.tt.id, quantity: 3 },
        { ticket_type_id: w.tt.id, quantity: 3 },
      ]),
      409,
      "sold_out",
    );
    assert.equal(await remaining(w), 5);
    expectOk(
      await orderReq(w.buyer.token, w.event.id, [
        { ticket_type_id: w.tt.id, quantity: 2 },
        { ticket_type_id: w.tt.id, quantity: 3 },
      ]),
      201,
    );
    assert.equal(await remaining(w), 0);
  });

  test("C-316 a ticket type of another event is 400 validation_error", async () => {
    const w = await world();
    const other = await createEvent(w.owner.token, w.org.id);
    const otherTt = await createTicketType(w.owner.token, w.org.id, other.id);
    await publish(w.owner.token, w.org.id, other.id);
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: otherTt.id, quantity: 1 }]), 400, "validation_error");
    expectError(
      await orderReq(w.buyer.token, w.event.id, [
        { ticket_type_id: w.tt.id, quantity: 1 },
        { ticket_type_id: otherTt.id, quantity: 1 },
      ]),
      400,
      "validation_error",
    );
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: GHOST, quantity: 1 }]), 400, "validation_error");
    assert.equal(await remaining(w), 100);
  });

  test("C-317 C-318 C-059 lines for one ticket type are added together against max_per_order", async () => {
    const w = await world({ tt: { quantity: 100 } });
    expectError(
      await orderReq(w.buyer.token, w.event.id, [
        { ticket_type_id: w.tt.id, quantity: 5 },
        { ticket_type_id: w.tt.id, quantity: 6 },
      ]),
      400,
      "max_per_order_exceeded",
    );
    assert.equal(await remaining(w), 100);
    const ok = await order(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 4 },
      { ticket_type_id: w.tt.id, quantity: 6 },
    ]);
    assert.equal(ok.order.total_cents, 10 * w.tt.price_cents);
    const units = ok.order.items.filter((i) => i.ticket_type_id === w.tt.id).reduce((n, i) => n + i.quantity, 0);
    assert.equal(units, 10);
    assert.equal(await remaining(w), 90);
  });

  test("C-318 C-266 a single line over the default max_per_order of 10 is 400 max_per_order_exceeded", async () => {
    const w = await world({ tt: { quantity: 100 } });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 11 }]), 400, "max_per_order_exceeded");
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 10 }]), 201);
  });

  test("C-318 max_per_order of 1 allows 1 and rejects 2", async () => {
    const w = await world({ tt: { quantity: 100, max_per_order: 1 } });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]), 400, "max_per_order_exceeded");
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
  });

  test("C-318 C-054 over max_per_order and over remaining at once is 400 before 409", async () => {
    const w = await world({ tt: { quantity: 5, max_per_order: 10 } });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 11 }]), 400, "max_per_order_exceeded");
  });

  test("C-319 C-073 ordering before sales_start is 409 sales_closed", async () => {
    const w = await world({ tt: { sales_start: futureIso(86_400_000) } });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 409, "sales_closed");
    assert.equal(await remaining(w), 100);
  });

  test("C-320 ordering after sales_end is 409 sales_closed", async () => {
    const w = await world({ tt: { sales_start: futureIso(-2 * 86_400_000), sales_end: futureIso(-3_600_000) } });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  test("C-319 C-320 ordering inside the sales window succeeds", async () => {
    const w = await world({ tt: { sales_start: futureIso(-3_600_000), sales_end: futureIso(86_400_000) } });
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
  });

  test("C-321 ordering after the event has started is 409 sales_closed", async () => {
    const w = await world({ event: { timezone: "UTC", starts_at_local: pastLocal(1), ends_at_local: "2031-01-01T00:00" } });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  test("C-321 an open sales_end does not keep sales open after the event has started", async () => {
    const w = await world({
      event: { timezone: "UTC", starts_at_local: pastLocal(1), ends_at_local: "2031-01-01T00:00" },
      tt: { sales_end: futureIso(30 * 86_400_000) },
    });
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  test("C-324 C-325 C-326 a free order is created paid with its tickets and writes no ledger entry", async () => {
    const w = await world({ tt: { price_cents: 0, quantity: 10 } });
    const body = expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]), 201);
    assert.equal(body.order.status, "paid");
    assert.equal(body.order.total_cents, 0);
    assert.equal(body.order.expires_at, null);
    assert.equal(body.tickets.length, 2);
    for (const t of body.tickets) {
      assert.equal(t.status, "valid");
      assert.equal(t.ticket_type_id, w.tt.id);
      assert.equal(t.order_id, body.order.id);
    }
    assert.equal(await remaining(w), 8);
    const entries = await orgLedger(w);
    assert.equal(entries.filter((e) => e.order_id === body.order.id).length, 0, "no ledger entry for a free order");
  });

  test("C-324 C-325 a mixed order with a free line and a paid line is not free", async () => {
    const w = await world({ tt: { price_cents: 0 } });
    const paidTt = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 700 });
    const body = expectOk(
      await orderReq(w.buyer.token, w.event.id, [
        { ticket_type_id: w.tt.id, quantity: 1 },
        { ticket_type_id: paidTt.id, quantity: 1 },
      ]),
      201,
    );
    assert.equal(body.order.status, "pending");
    assert.equal(body.order.total_cents, 700);
  });

  test("C-288 C-038 a malformed items list is 400 validation_error and creates nothing", async () => {
    const w = await world();
    const tt = w.tt.id;
    const bodies: unknown[] = [
      {},
      { items: null },
      { items: [] },
      { items: "x" },
      { items: {} },
      { items: [null] },
      { items: [{ quantity: 1 }] },
      { items: [{ ticket_type_id: tt }] },
      { items: [{ ticket_type_id: tt, quantity: 0 }] },
      { items: [{ ticket_type_id: tt, quantity: -1 }] },
      { items: [{ ticket_type_id: tt, quantity: 1.5 }] },
      { items: [{ ticket_type_id: tt, quantity: "2" }] },
      { items: [{ ticket_type_id: tt, quantity: null }] },
      { items: [{ ticket_type_id: 42, quantity: 1 }] },
      { items: [{ ticket_type_id: null, quantity: 1 }] },
    ];
    for (const body of bodies) expectError(await postOrder(w.buyer.token, w.event.id, body, key()), 400, "validation_error");
    for (const raw of ["{not json", "[]", "null", "\"items\""]) {
      const res = await api("POST", `/api/events/${w.event.id}/orders`, {
        token: w.buyer.token,
        raw,
        headers: { "content-type": "application/json", "idempotency-key": key() },
      });
      expectError(res, 400, "validation_error");
    }
    assert.equal((await myOrders(w.buyer.token)).length, 0);
    assert.equal(await remaining(w), 100);
  });

  test("C-288 C-557 a huge quantity is a 400, never a 5xx", async () => {
    const w = await world();
    for (const q of [1_000_000_000, Number.MAX_SAFE_INTEGER, 1e300]) {
      const res = await postOrder(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: q }] }, key());
      expectError(res, 400);
    }
    assert.equal(await remaining(w), 100);
  });

  test("C-290 creating an order needs a valid token", async () => {
    const w = await world();
    expectError(await postOrder("", w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }, key()), 401, "unauthenticated");
    expectError(
      await api("POST", `/api/events/${w.event.id}/orders`, { idem: key(), body: { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] } }),
      401,
      "unauthenticated",
    );
    expectError(await postOrder("bogus", w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }, key()), 401, "unauthenticated");
    expectError(await postOrder("bogus", GHOST, { items: [] }, null), 401, "unauthenticated");
    assert.equal(await remaining(w), 100);
  });

  test("C-286 C-314 sequential orders never sell more than quantity", async () => {
    const w = await world({ tt: { quantity: 7 } });
    let sold = 0;
    for (let i = 0; i < 5; i++) {
      const res = await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
      if (res.status === 201) {
        sold += 2;
        expectOk(await payReq(w.buyer.token, res.body.order.id));
      } else expectError(res, 409, "sold_out");
    }
    assert.equal(sold, 6);
    assert.equal(await remaining(w), 1);
    const last = expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
    expectOk(await payReq(w.buyer.token, last.order.id));
    assert.equal(await remaining(w), 0);
  });
});
