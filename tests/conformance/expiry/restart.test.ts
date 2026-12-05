import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectOk } from "../lib/http.ts";
import { order, payReq, register, world } from "../lib/fixtures.ts";
import type { OrderBody, User } from "../lib/fixtures.ts";
import { compose, findStack } from "../lib/docker.ts";
import { at, createHook, quiet, waitAt } from "../lib/hooks.ts";
import { pathOf, startReceiver, WEBHOOKS_SKIP } from "../lib/webhooks.ts";

const RESTART_SKIP: string | false =
  process.env.CONFORMANCE_RESTART === "1" ? false : "restarts the app container: run alone with CONFORMANCE_RESTART=1 against a stack nobody else is testing";

async function restartApp(): Promise<number> {
  const stack = await findStack();
  assert.ok(stack, "no compose stack publishes the base URL's port");
  const started = Date.now();
  await compose(stack, ["restart", "app"], 120_000);
  await eventually(
    "the app to answer /api/health with 200 after the restart",
    async () => (await api("GET", "/api/health").catch(() => null))?.status === 200,
    60_000,
    250,
  );
  return (Date.now() - started) / 1000;
}

describe("restart", () => {
  test("C-017 C-016 data persists across a restart of the app and health returns within 60 seconds", { skip: RESTART_SKIP, timeout: 180_000 }, async () => {
    const a = await register();
    const w = await world();
    const paid = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectOk(await payReq(w.buyer.token, paid.order.id));
    const seconds = await restartApp();
    assert.ok(seconds <= 60, `health took ${seconds} s after the restart`);
    const login = expectOk(await api<{ user: User; token: string }>("POST", "/api/auth/login", { body: { email: a.email, password: a.password } }));
    assert.equal(login.user.id, a.user.id);
    const again = expectOk(await api<OrderBody>("GET", `/api/orders/${paid.order.id}`, { token: w.buyer.token }));
    assert.equal(again.order.status, "paid");
    assert.equal(again.tickets.length, 1);
    expectOk(await api("GET", `/api/events/${w.event.id}`));
  });

  test(
    "C-524 C-521 a delivery pending across an app restart is delivered exactly once afterwards",
    { skip: RESTART_SKIP || WEBHOOKS_SKIP, timeout: 240_000 },
    async () => {
      const w = await world();
      const rx = await startReceiver();
      let open = false;
      const successes: number[] = [];
      try {
        const url = rx.url();
        const path = pathOf(url);
        rx.onPath(path, (d, _n, res) => {
          if (open) successes.push(d.at);
          res.writeHead(open ? 200 : 500).end();
        });
        await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
        const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
        expectOk(await payReq(w.buyer.token, o.order.id));
        await waitAt(rx, path, 1, "order.paid");
        await restartApp();
        open = true;
        await eventually("a successful delivery after the restart", () => Promise.resolve(successes.length >= 1), 120_000, 250);
        await quiet(10_000);
        const all = at(rx, path);
        assert.equal(successes.length, 1, `the receiver accepted ${successes.length} deliveries for one payment`);
        assert.equal(new Set(all.map((d) => d.body.id)).size, 1, "one logical delivery id across the restart");
        assert.ok(all.every((d) => d.at <= (successes[0] ?? 0)), "attempts continued after the successful one");
      } finally {
        await rx.close();
      }
    },
  );
});
