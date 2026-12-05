import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { eventually, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { order, orderReq, register, ticketType, world } from "../lib/fixtures.ts";
import { cancelOrder, join, myPosition, ordersFor, soldOutWorld } from "../lib/money.ts";
import { SHORT_HOLD_SKIP } from "../lib/orders.ts";

function no5xx(all: Pick<Res<unknown>, "status" | "req" | "text">[]): void {
  for (const r of all) assert.ok(r.status < 500, `${r.req}: ${r.status} ${r.text.slice(0, 200)}`);
}

describe("waitlist under concurrency", () => {
  test("C-407 C-408 concurrent joins get unique consecutive positions from 1", async () => {
    const w = await soldOutWorld(1, 0, { pay: true });
    const users = await Promise.all(Array.from({ length: 20 }, () => register()));
    const all = await Promise.all(users.map((u) => join(u.token, w.event.id, w.tt.id)));
    no5xx(all);
    for (const r of all) assert.equal(r.status, 201, `${r.req}: ${r.text}`);
    const positions = all.map((r) => r.body.position).sort((a, b) => a - b);
    assert.deepEqual(positions, Array.from({ length: 20 }, (_, i) => i + 1));
    const read = await Promise.all(users.map((u) => myPosition(u.token, w.event.id, w.tt.id)));
    assert.deepEqual(read.map((r) => expectOk(r).position), all.map((r) => r.body.position));
  });

  test("C-406 the same user joining concurrently is on the list once", async () => {
    const w = await soldOutWorld(1, 0, { pay: true });
    const u = await register();
    const all = await Promise.all(Array.from({ length: 8 }, () => join(u.token, w.event.id, w.tt.id)));
    no5xx(all);
    assert.equal(all.filter((r) => r.status === 201).length, 1, all.map((r) => r.status).join(","));
    for (const r of all.filter((x) => x.status !== 201)) assert.equal(r.err?.code, "already_on_waitlist");
    const late = await register();
    assert.equal(expectOk(await join(late.token, w.event.id, w.tt.id), 201).position, 2);
  });

  test("C-420 C-417 concurrent cancellations promote each waiter at most once and never oversell", { skip: SHORT_HOLD_SKIP }, async () => {
    const w = await world({ tt: { quantity: 6 } });
    const holders = await Promise.all(Array.from({ length: 6 }, () => register()));
    const orders = await Promise.all(holders.map((h) => order(h.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
    const waiters = await Promise.all(Array.from({ length: 4 }, () => register()));
    for (const u of waiters) expectOk(await join(u.token, w.event.id, w.tt.id), 201);
    const cancels = await Promise.all(orders.map((o, i) => cancelOrder(holders[i]?.token ?? "", o.order.id)));
    no5xx(cancels);
    for (const c of cancels) assert.equal(c.status, 200, `${c.req}: ${c.text}`);
    const lists = await eventually("every waiter promoted", async () => {
      const ls = await Promise.all(waiters.map((u) => ordersFor(u.token, w.event.id)));
      return ls.every((l) => l.length >= 1) ? ls : undefined;
    });
    for (const l of lists) {
      assert.equal(l.length, 1, "a waiter is promoted at most once");
      assert.deepEqual(l[0]?.items.map((i) => i.quantity), [1]);
    }
    const tt = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.equal(tt.remaining, 2);
    const buyers = await Promise.all(Array.from({ length: 5 }, () => register()));
    const grabs = await Promise.all(buyers.map((b) => orderReq(b.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
    no5xx(grabs);
    assert.equal(grabs.filter((r) => r.status === 201).length, 2);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
  });

  test("C-412 C-415 concurrent joins racing a cancellation promote exactly one waiter for one unit", async () => {
    const w = await soldOutWorld(1, 1);
    const extra = await Promise.all(Array.from({ length: 10 }, () => register()));
    const [cancel, ...joins] = await Promise.all([cancelOrder(w.buyer.token, w.holder.order.id), ...extra.map((u) => join(u.token, w.event.id, w.tt.id))]);
    no5xx([cancel, ...joins]);
    const first = w.waiters[0];
    assert.ok(first);
    await eventually("first waiter promoted", async () => (await ordersFor(first.token, w.event.id)).length === 1);
    const promotedExtra = await Promise.all(extra.map((u) => ordersFor(u.token, w.event.id)));
    assert.equal(promotedExtra.filter((l) => l.length > 0).length, 0);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
  });
});
