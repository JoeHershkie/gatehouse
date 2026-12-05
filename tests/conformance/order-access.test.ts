import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, listAll } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { order, paidOrder, payReq, register, world } from "./lib/fixtures.ts";
import type { Order, OrderBody } from "./lib/fixtures.ts";
import { cancelReq, getOrder, myOrders } from "./lib/orders.ts";

describe("who may see an order", () => {
  test("C-296 C-297 the buyer reads their order as 200 {order, tickets}", async () => {
    const w = await world();
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const body = await getOrder(w.buyer.token, o.order.id);
    assert.equal(body.order.id, o.order.id);
    assert.equal(body.order.status, "paid");
    assert.equal(body.tickets.length, 2);
  });

  test("C-137 C-298 an owner of the event's org reads a buyer's order", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const body = await getOrder(w.owner.token, o.order.id);
    assert.equal(body.order.id, o.order.id);
    assert.equal(body.order.user_id, w.buyer.user.id);
  });

  test("C-673 C-298 staff of the event's org read a buyer's order", async () => {
    const w = await world();
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const body = await getOrder(w.staff.token, o.order.id);
    assert.equal(body.order.id, o.order.id);
  });

  test("C-139 C-045 another attendee, or a member of another org, gets 404 for someone else's order", async () => {
    const w = await world();
    const other = await world();
    const stranger = await register();
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await api("GET", `/api/orders/${o.order.id}`, { token: stranger.token }), 404, "not_found");
    expectError(await api("GET", `/api/orders/${o.order.id}`, { token: other.owner.token }), 404, "not_found");
    expectError(await api("GET", `/api/orders/${o.order.id}`, { token: other.buyer.token }), 404, "not_found");
  });

  test("C-139 an attendee reads their own order but not one bought by a member of the org", async () => {
    const w = await world();
    const ownersOrder = await order(w.owner.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await api("GET", `/api/orders/${ownersOrder.order.id}`, { token: w.buyer.token }), 404, "not_found");
    const mine = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectOk(await api("GET", `/api/orders/${mine.order.id}`, { token: w.buyer.token }));
  });

  test("C-296 reading an order needs a token, before any 404", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await api("GET", `/api/orders/${o.order.id}`), 401, "unauthenticated");
    expectError(await api("GET", "/api/orders/00000000-0000-4000-8000-000000000000"), 401, "unauthenticated");
  });
});

describe("who may pay or cancel an order", () => {
  test("C-140 an owner pays and cancels their own orders in their own org", async () => {
    const w = await world();
    const a = await order(w.owner.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(expectOk(await payReq(w.owner.token, a.order.id)).order.status, "paid");
    const b = await order(w.owner.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(expectOk(await cancelReq(w.owner.token, b.order.id)).order.status, "cancelled");
  });

  test("C-141 staff pay and cancel their own orders", async () => {
    const w = await world();
    const a = await order(w.staff.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(expectOk(await payReq(w.staff.token, a.order.id)).order.status, "paid");
    const b = await order(w.staff.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(expectOk(await cancelReq(w.staff.token, b.order.id)).order.status, "cancelled");
  });

  test("C-142 C-293 C-295 an attendee pays and cancels their own orders", async () => {
    const w = await world();
    const a = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(expectOk(await payReq(w.buyer.token, a.order.id)).order.status, "paid");
    const b = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(expectOk(await cancelReq(w.buyer.token, b.order.id)).order.status, "cancelled");
  });

  test("C-675 C-140 C-293 an owner paying a buyer's order in their org gets 403 forbidden and the order stays pending", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await payReq(w.owner.token, o.order.id), 403, "forbidden");
    expectError(await payReq(w.staff.token, o.order.id), 403, "forbidden");
    assert.equal((await getOrder(w.buyer.token, o.order.id)).order.status, "pending");
  });

  test("C-676 C-141 C-295 staff cancelling a buyer's order in their org get 403 forbidden and the order stays pending", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await cancelReq(w.staff.token, o.order.id), 403, "forbidden");
    expectError(await cancelReq(w.owner.token, o.order.id), 403, "forbidden");
    assert.equal((await getOrder(w.buyer.token, o.order.id)).order.status, "pending");
  });

  test("C-675 C-053 an owner paying a buyer's order with an invalid card gets 403 before 400", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await payReq(w.owner.token, o.order.id, "not-a-card"), 403, "forbidden");
    expectError(await api("POST", `/api/orders/${o.order.id}/pay`, { token: w.owner.token, body: {} }), 403, "forbidden");
  });

  test("C-147 C-142 C-293 anyone else paying someone's order gets 404", async () => {
    const w = await world();
    const other = await world();
    const stranger = await register();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await payReq(stranger.token, o.order.id), 404, "not_found");
    expectError(await payReq(other.owner.token, o.order.id), 404, "not_found");
    expectError(await payReq(stranger.token, o.order.id, "garbage"), 404, "not_found");
    assert.equal((await getOrder(w.buyer.token, o.order.id)).order.status, "pending");
  });

  test("C-569 C-147 C-295 anyone else cancelling someone's order gets 404", async () => {
    const w = await world();
    const other = await world();
    const stranger = await register();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await cancelReq(stranger.token, o.order.id), 404, "not_found");
    expectError(await cancelReq(other.staff.token, o.order.id), 404, "not_found");
    assert.equal((await getOrder(w.buyer.token, o.order.id)).order.status, "pending");
  });

  test("C-147 a paid order of someone else is still 404 to a stranger, not 409", async () => {
    const w = await world();
    const stranger = await register();
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await payReq(stranger.token, o.order.id), 404, "not_found");
    expectError(await cancelReq(stranger.token, o.order.id), 404, "not_found");
  });

  test("C-675 C-676 an owner cancelling a buyer's paid order gets 403, not 409", async () => {
    const w = await world();
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await cancelReq(w.owner.token, o.order.id), 403, "forbidden");
    expectError(await payReq(w.owner.token, o.order.id), 403, "forbidden");
  });

  test("C-293 C-295 paying or cancelling without a token is 401", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await api("POST", `/api/orders/${o.order.id}/pay`, { body: { card_number: "4242424242424242" } }), 401, "unauthenticated");
    expectError(await api("POST", `/api/orders/${o.order.id}/cancel`), 401, "unauthenticated");
    expectError(await api("POST", `/api/orders/${o.order.id}/cancel`, { token: "bogus" }), 401, "unauthenticated");
  });
});

describe("order lists", () => {
  test("C-299 C-300 /api/me/orders lists only the caller's orders, oldest first", async () => {
    const w = await world();
    const a1 = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const theirs = await order(w.owner.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const a2 = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const mine = await myOrders(w.buyer.token);
    assert.deepEqual(mine.map((o) => o.id), [a1.order.id, a2.order.id]);
    for (const o of mine) assert.equal(o.user_id, w.buyer.user.id);
    assert.ok(!(await myOrders(w.owner.token)).some((o) => o.id === a1.order.id));
    assert.ok((await myOrders(w.owner.token)).some((o) => o.id === theirs.order.id));
    const page = expectOk(await api<Page<Order>>("GET", "/api/me/orders?limit=1", { token: w.buyer.token }));
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0]?.id, a1.order.id);
    assert.equal(typeof page.next_cursor, "string");
  });

  test("C-301 /api/me/orders needs a token", async () => {
    expectError(await api("GET", "/api/me/orders"), 401, "unauthenticated");
    expectError(await api("GET", "/api/me/orders", { token: "nope" }), 401, "unauthenticated");
  });

  test("C-305 C-306 C-137 /api/orgs/{orgId}/orders lists orders for the org's events only", async () => {
    const w = await world();
    const other = await world();
    const mine = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const paid = await paidOrder(other.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const elsewhere = await order(w.buyer.token, other.event.id, [{ ticket_type_id: other.tt.id, quantity: 1 }]);
    const list = await listAll<Order>(`/api/orgs/${w.org.id}/orders`, w.owner.token);
    const ids = list.map((o) => o.id);
    assert.deepEqual(ids, [mine.order.id, paid.order.id]);
    assert.ok(!ids.includes(elsewhere.order.id));
    for (const o of list) assert.equal(o.event_id, w.event.id);
  });

  test("C-307 C-673 staff list the org's orders and attendees and strangers get 404", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const list = await listAll<Order>(`/api/orgs/${w.org.id}/orders`, w.staff.token);
    assert.deepEqual(list.map((x) => x.id), [o.order.id]);
    expectError(await api("GET", `/api/orgs/${w.org.id}/orders`, { token: w.buyer.token }), 404, "not_found");
    const outsider = await world();
    expectError(await api("GET", `/api/orgs/${w.org.id}/orders`, { token: outsider.owner.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/orders`), 401, "unauthenticated");
  });

  test("C-296 C-298 an order read by the org's staff matches what the buyer sees", async () => {
    const w = await world();
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const asBuyer = await getOrder(w.buyer.token, o.order.id);
    const asStaff = expectOk(await api<OrderBody>("GET", `/api/orders/${o.order.id}`, { token: w.staff.token }));
    assert.equal(asStaff.order.total_cents, asBuyer.order.total_cents);
    assert.equal(asStaff.order.status, asBuyer.order.status);
    assert.deepEqual(asStaff.tickets.map((t) => t.id).sort(), asBuyer.tickets.map((t) => t.id).sort());
  });
});
