import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk } from "../lib/http.ts";
import { order, payReq, register, world } from "../lib/fixtures.ts";
import type { Order, OrderBody, Ticket } from "../lib/fixtures.ts";
import { at, createHook, quiet, waitAt } from "../lib/hooks.ts";
import { pathOf, startReceiver, WEBHOOKS_SKIP } from "../lib/webhooks.ts";

const N = 20;

describe("webhooks under concurrency", () => {
  test("C-523 C-521 C-522 concurrent payments and check-ins give exactly one delivery per action per subscribed webhook", { skip: WEBHOOKS_SKIP, timeout: 120_000 }, async () => {
    const w = await world({ tt: { quantity: 500, price_cents: 1200 } });
    const rx = await startReceiver();
    try {
      const a = rx.url();
      const b = rx.url();
      const none = rx.url();
      await createHook(w.owner.token, w.org.id, a, ["order.paid", "ticket.checked_in"]);
      await createHook(w.owner.token, w.org.id, b, ["order.paid", "ticket.checked_in"]);
      await createHook(w.owner.token, w.org.id, none, ["event.cancelled"]);
      const buyers = await Promise.all(Array.from({ length: N }, () => register()));
      const orders = await Promise.all(buyers.map((u) => order(u.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
      const pays = await Promise.all(
        orders.flatMap((o, i) => {
          const tok = buyers[i]?.token ?? "";
          return [payReq(tok, o.order.id), payReq(tok, o.order.id)];
        }),
      );
      for (const p of pays) assert.ok(p.status === 200 || p.status === 409, `${p.req} -> ${p.status} ${p.text.slice(0, 200)}`);
      assert.equal(pays.filter((p) => p.status === 200).length, N, "each order is paid exactly once");
      const tickets: Ticket[] = [];
      for (const [i, o] of orders.entries()) {
        const body = expectOk(await api<OrderBody>("GET", `/api/orders/${o.order.id}`, { token: buyers[i]?.token }));
        tickets.push(...body.tickets);
      }
      assert.equal(tickets.length, N);
      const checks = await Promise.all(
        tickets.flatMap((t) =>
          [w.owner.token, w.staff.token].map((tok) => api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, { token: tok, body: { code: t.code } })),
        ),
      );
      assert.equal(checks.filter((c) => c.status === 200).length, N, "each ticket is checked in exactly once");
      for (const u of [a, b]) {
        await waitAt(rx, pathOf(u), 2 * N, undefined, 60_000);
      }
      await quiet(5000);
      const want = new Set(orders.map((o) => o.order.id));
      for (const u of [a, b]) {
        const got = at(rx, pathOf(u));
        const paid = got.filter((d) => d.body.type === "order.paid");
        const checked = got.filter((d) => d.body.type === "ticket.checked_in");
        assert.equal(paid.length, N, `order.paid deliveries at ${pathOf(u)}`);
        assert.equal(checked.length, N, `ticket.checked_in deliveries at ${pathOf(u)}`);
        assert.equal(new Set(got.map((d) => d.body.id)).size, got.length, "duplicate payload ids");
        assert.deepEqual(new Set(paid.map((d) => (d.body.data as { order: Order }).order.id)), want);
        assert.deepEqual(new Set(checked.map((d) => (d.body.data as { ticket: Ticket }).ticket.id)), new Set(tickets.map((t) => t.id)));
      }
      assert.equal(at(rx, pathOf(none)).length, 0);
    } finally {
      await rx.close();
    }
  });
});
