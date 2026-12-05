import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, sleep } from "./lib/http.ts";
import { createEvent, createTicketType, key, orderReq, payReq, publish, register, world } from "./lib/fixtures.ts";
import { myOrders, postOrder, remaining } from "./lib/orders.ts";

describe("order idempotency keys", () => {
  test("C-327 C-289 an order without an Idempotency-Key is 400 and creates nothing", async () => {
    const w = await world();
    expectError(await postOrder(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }, null), 400, "validation_error");
    assert.equal((await myOrders(w.buyer.token)).length, 0);
    assert.equal(await remaining(w), 100);
  });

  test("C-328 an empty Idempotency-Key is 400", async () => {
    const w = await world();
    expectError(await postOrder(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }, ""), 400, "validation_error");
    assert.equal((await myOrders(w.buyer.token)).length, 0);
  });

  test("C-328 an Idempotency-Key of 1 and of 255 characters is accepted and 256 is 400", async () => {
    const w = await world();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    expectOk(await postOrder(w.buyer.token, w.event.id, { items }, "a"), 201);
    expectOk(await postOrder(w.buyer.token, w.event.id, { items }, "k".repeat(254) + "x"), 201);
    expectError(await postOrder(w.buyer.token, w.event.id, { items }, "k".repeat(256)), 400, "validation_error");
    expectError(await postOrder(w.buyer.token, w.event.id, { items }, "k".repeat(5000)), 400, "validation_error");
    assert.equal((await myOrders(w.buyer.token)).length, 2);
  });

  test("C-329 an Idempotency-Key with a non-printable or non-ASCII character is 400", async () => {
    const w = await world();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    let sent = 0;
    for (const k of ["a\tb", "key\u007f", "café-key", "k\u0001"]) {
      let res;
      try {
        res = await postOrder(w.buyer.token, w.event.id, { items }, k);
      } catch {
        continue;
      }
      sent++;
      expectError(res, 400, "validation_error");
    }
    assert.ok(sent >= 1, "at least one non-printable key reached the server");
    expectOk(await postOrder(w.buyer.token, w.event.id, { items }, "printable ~!@#$%^&*()_+{}|:<>?"), 201);
    assert.equal((await myOrders(w.buyer.token)).length, 1);
  });

  test("C-332 C-333 C-334 the same key and body returns the original response and status and creates nothing new", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const k = key();
    const items = [{ ticket_type_id: w.tt.id, quantity: 2 }];
    const first = await orderReq(w.buyer.token, w.event.id, items, k);
    expectOk(first, 201);
    const again = await orderReq(w.buyer.token, w.event.id, items, k);
    assert.equal(again.status, 201, "same status code");
    assert.deepEqual(again.json, first.json, "same body");
    assert.equal((await myOrders(w.buyer.token)).length, 1);
    assert.equal(await remaining(w), 8);
  });

  test("C-332 C-334 a replay after the order was paid returns the same order and creates nothing", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const k = key();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    const first = expectOk(await orderReq(w.buyer.token, w.event.id, items, k), 201);
    expectOk(await payReq(w.buyer.token, first.order.id));
    const again = await orderReq(w.buyer.token, w.event.id, items, k);
    assert.equal(again.status, 201);
    assert.equal(again.body.order.id, first.order.id);
    assert.equal((await myOrders(w.buyer.token)).length, 1);
    assert.equal(await remaining(w), 9);
  });

  test("C-332 C-333 a replayed free order returns the same paid order and tickets", async () => {
    const w = await world({ tt: { price_cents: 0, quantity: 10 } });
    const k = key();
    const items = [{ ticket_type_id: w.tt.id, quantity: 2 }];
    const first = await orderReq(w.buyer.token, w.event.id, items, k);
    expectOk(first, 201);
    const again = await orderReq(w.buyer.token, w.event.id, items, k);
    assert.equal(again.status, 201);
    assert.deepEqual(again.json, first.json);
    assert.equal(await remaining(w), 8);
  });

  test("C-335 line order does not make a body different", async () => {
    const w = await world();
    const b = await createTicketType(w.owner.token, w.org.id, w.event.id);
    const k = key();
    const first = expectOk(
      await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }, { ticket_type_id: b.id, quantity: 2 }], k),
      201,
    );
    const again = await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: b.id, quantity: 2 }, { ticket_type_id: w.tt.id, quantity: 1 }], k);
    assert.equal(again.status, 201);
    assert.equal(again.body.order.id, first.order.id);
    assert.equal((await myOrders(w.buyer.token)).length, 1);
  });

  test("C-336 how lines are split does not make a body different", async () => {
    const w = await world();
    const k = key();
    const first = expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }], k), 201);
    const again = await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }, { ticket_type_id: w.tt.id, quantity: 2 }], k);
    assert.equal(again.status, 201);
    assert.equal(again.body.order.id, first.order.id);
    assert.equal(await remaining(w), 97);
  });

  test("C-337 C-074 the same key with a different body is 409 idempotency_conflict and creates nothing", async () => {
    const w = await world();
    const k = key();
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], k), 201);
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], k), 409, "idempotency_conflict");
    const b = await createTicketType(w.owner.token, w.org.id, w.event.id);
    expectError(
      await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }, { ticket_type_id: b.id, quantity: 1 }], k),
      409,
      "idempotency_conflict",
    );
    assert.equal((await myOrders(w.buyer.token)).length, 1);
    assert.equal(await remaining(w), 99);
  });

  test("C-337 C-313 the same key with a different body that could not be filled is still 409 idempotency_conflict, not sold_out", async () => {
    const w = await world({ tt: { quantity: 2 } });
    const k = key();
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], k), 201);
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], k), 409, "idempotency_conflict");
    assert.equal((await myOrders(w.buyer.token)).length, 1);
    assert.equal(await remaining(w), 1);
  });

  test("C-337 C-054 the same key with a different body that is itself invalid is 400, not 409 idempotency_conflict", async () => {
    const w = await world({ tt: { quantity: 50, max_per_order: 3 } });
    const k = key();
    const first = expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], k), 201);
    expectOk(await payReq(w.buyer.token, first.order.id));
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 4 }], k), 400, "max_per_order_exceeded");
    for (const items of [[{ ticket_type_id: w.tt.id, quantity: 0 }], [{ ticket_type_id: w.tt.id, quantity: "2" }], [{ ticket_type_id: w.tt.id }], []]) {
      expectError(await api("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: k, body: { items } }), 400, "validation_error");
    }
    assert.equal((await myOrders(w.buyer.token)).length, 1);
    assert.equal(await remaining(w), 49);
  });

  test("C-337 the same key on another event's order is 409 idempotency_conflict", async () => {
    const w = await world();
    const ev2 = await createEvent(w.owner.token, w.org.id);
    const tt2 = await createTicketType(w.owner.token, w.org.id, ev2.id);
    await publish(w.owner.token, w.org.id, ev2.id);
    const k = key();
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], k), 201);
    expectError(await orderReq(w.buyer.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 1 }], k), 409, "idempotency_conflict");
    assert.equal((await myOrders(w.buyer.token)).length, 1);
  });

  test("C-330 keys are scoped per user: two users with one key get two orders", async () => {
    const w = await world();
    const other = await register();
    const k = key();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    const a = expectOk(await orderReq(w.buyer.token, w.event.id, items, k), 201);
    const b = expectOk(await orderReq(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], k), 201);
    assert.notEqual(a.order.id, b.order.id);
    assert.equal(b.order.user_id, other.user.id);
    assert.equal(await remaining(w), 97);
  });

  test("C-338 a request that failed with 409 does not use up its key", async () => {
    const w = await world({ tt: { quantity: 3 } });
    const k = key();
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 5 }], k), 409, "sold_out");
    const ok = expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], k), 201);
    assert.equal(ok.order.status, "pending");
    assert.equal(await remaining(w), 1);
  });

  test("C-338 a request that failed with 400 does not use up its key, even with the same body", async () => {
    const w = await world({ tt: { quantity: 3, max_per_order: 2 } });
    const k = key();
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }], k), 400, "max_per_order_exceeded");
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], k), 201);
    assert.equal(await remaining(w), 1);
  });

  test("C-338 a sold_out failure retried with the same key and body succeeds once inventory is back", async () => {
    const w = await world({ tt: { quantity: 2 } });
    const other = await register();
    const blocker = expectOk(await orderReq(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]), 201);
    const k = key();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    expectError(await orderReq(w.buyer.token, w.event.id, items, k), 409, "sold_out");
    expectOk(await api("POST", `/api/orders/${blocker.order.id}/cancel`, { token: other.token }));
    expectOk(await orderReq(w.buyer.token, w.event.id, items, k), 201);
    assert.equal(await remaining(w), 1);
  });

  test("C-331 a key is still remembered after a pause (the 24 hour lower bound cannot be waited out here)", async () => {
    const w = await world();
    const k = key();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    const first = expectOk(await orderReq(w.buyer.token, w.event.id, items, k), 201);
    await sleep(3000);
    const again = await orderReq(w.buyer.token, w.event.id, items, k);
    assert.equal(again.status, 201);
    assert.equal(again.body.order.id, first.order.id);
    expectError(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], k), 409, "idempotency_conflict");
  });
});
