import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectError, expectOk } from "../lib/http.ts";
import { cancelOrder, join, leave, myPosition, ordersFor, soldOutWorld } from "../lib/money.ts";

describe("waitlist edges", { concurrency: true }, () => {
  test("C-408 C-409 someone who leaves and joins again goes to the back of the line", async () => {
    const w = await soldOutWorld(1, 3);
    const [a, b, c] = w.waiters;
    assert.ok(a && b && c);
    expectOk(await leave(a.token, w.event.id, w.tt.id), 204);
    const again = expectOk(await join(a.token, w.event.id, w.tt.id), 201);
    assert.equal(again.position, 3, "first come, first served: the rejoin is the newest entry");
    assert.equal(expectOk(await myPosition(b.token, w.event.id, w.tt.id)).position, 1);
    assert.equal(expectOk(await myPosition(c.token, w.event.id, w.tt.id)).position, 2);
  });

  test("C-411 C-417 C-406 once promoted, leaving is 404 and joining again is allowed only while the type stays sold out", async () => {
    const w = await soldOutWorld(1, 2);
    const [a, b] = w.waiters;
    assert.ok(a && b);
    expectOk(await cancelOrder(w.buyer.token, w.holder.order.id));
    const promoted = await eventually("the first waiter is promoted", async () => (await ordersFor(a.token, w.event.id))[0]);
    assert.equal(promoted.status, "pending");
    expectError(await leave(a.token, w.event.id, w.tt.id), 404, "not_found");
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
    assert.equal(expectOk(await myPosition(b.token, w.event.id, w.tt.id)).position, 1);
    const rejoin = expectOk(await join(a.token, w.event.id, w.tt.id), 201);
    assert.equal(rejoin.position, 2, "the promoted buyer's unit is held, so the type is still sold out and they join behind b");
  });

  test("C-403 C-281 joining the waitlist of a cancelled event is 404", async () => {
    const w = await soldOutWorld(1, 1);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    expectError(await join(w.staff.token, w.event.id, w.tt.id), 404, "not_found");
    const [a] = w.waiters;
    assert.ok(a);
    expectError(await myPosition(a.token, w.event.id, w.tt.id), 404, "not_found");
  });
});
