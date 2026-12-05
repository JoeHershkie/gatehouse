import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { expectIso, expectOk } from "./lib/http.ts";
import { paidOrder, world } from "./lib/fixtures.ts";
import type { Ticket } from "./lib/fixtures.ts";
import { at, createHook, hookReq, quiet, waitAt } from "./lib/hooks.ts";
import type { Hooked } from "./lib/hooks.ts";
import { WEBHOOKS_SKIP, pathOf, startReceiver } from "./lib/webhooks.ts";
import { absent, held, recipient, sameEmail, transfer, transferReq } from "./lib/transfers.ts";

const skip = WEBHOOKS_SKIP;
const TYPE = "ticket.transferred";

async function withHooks(sets: string[][], fn: (hs: Hooked[]) => Promise<void>): Promise<void> {
  const rxs = await Promise.all(sets.map(() => startReceiver()));
  try {
    const hs: Hooked[] = [];
    for (const [i, events] of sets.entries()) {
      const rx = rxs[i];
      assert.ok(rx);
      const w = await world();
      const url = rx.url();
      const { webhook, secret } = await createHook(w.owner.token, w.org.id, url, events);
      hs.push({ w, rx, url, path: pathOf(url), hook: webhook, secret });
    }
    await fn(hs);
  } finally {
    await Promise.all(rxs.map((r) => r.close()));
  }
}

describe("ticket.transferred webhook", () => {
  test("C-866 a webhook can subscribe to ticket.transferred", async () => {
    const w = await world();
    const body = expectOk(await hookReq(w.owner.token, w.org.id, "https://example.com/transfers", [TYPE]), 201);
    assert.deepEqual(body.webhook.events, [TYPE]);
  });

  test("C-851 C-852 C-853 C-866 a transfer delivers ticket.transferred with data {ticket without its code, from_email, to_email}", { skip }, async () => {
    await withHooks([[TYPE]], async ([h]) => {
      assert.ok(h);
      const paid = await paidOrder(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }]);
      const t = paid.tickets[0];
      assert.ok(t);
      const to = await recipient();
      await transfer(h.w.buyer.token, t.id, to.email);
      const fresh = (await held(to.token, t.id)).code;
      const [d] = await waitAt(h.rx, h.path, 1, TYPE);
      assert.ok(d);
      assert.equal(d.body.type, TYPE);
      assert.equal(typeof d.body.id, "string");
      expectIso(d.body.created_at, "delivery created_at");
      const data = d.body.data as { ticket?: Ticket; from_email?: string; to_email?: string };
      assert.ok(data.ticket && typeof data.ticket === "object", `data.ticket missing: ${d.raw.slice(0, 300)}`);
      assert.equal(data.ticket.id, t.id);
      assert.ok(!("code" in data.ticket) || data.ticket.code === null, `data.ticket carries a code: ${d.raw.slice(0, 300)}`);
      sameEmail(data.ticket.holder_email, to.email, "data.ticket.holder_email");
      sameEmail(data.from_email, h.w.buyer.email, "data.from_email");
      sameEmail(data.to_email, to.email, "data.to_email");
      absent(d.raw, fresh, "the ticket.transferred delivery (new code)");
      absent(d.raw, t.code, "the ticket.transferred delivery (old code)");
    });
  });

  test("C-851 C-852 each transfer fires its own delivery with that transfer's from_email and to_email", { skip }, async () => {
    await withHooks([[TYPE]], async ([h]) => {
      assert.ok(h);
      const paid = await paidOrder(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }]);
      const t = paid.tickets[0];
      assert.ok(t);
      const a = await recipient("A");
      const b = await recipient("B");
      await transfer(h.w.buyer.token, t.id, a.email);
      await transfer(a.token, t.id, b.email);
      const got = await waitAt(h.rx, h.path, 2, TYPE);
      const pairs = got.map((d) => {
        const data = d.body.data as { from_email?: string; to_email?: string };
        return `${String(data.from_email).toLowerCase()}>${String(data.to_email).toLowerCase()}`;
      });
      assert.deepEqual(pairs.sort(), [`${h.w.buyer.email}>${a.email}`.toLowerCase(), `${a.email}>${b.email}`.toLowerCase()].sort());
      assert.notEqual(got[0]?.body.id, got[1]?.body.id, "two transfers are two deliveries with different ids");
    });
  });

  test("C-851 a refused transfer fires no ticket.transferred, and a webhook not subscribed to it gets none", { skip }, async () => {
    await withHooks([[TYPE], ["order.paid"]], async ([h, other]) => {
      assert.ok(h && other);
      const paid = await paidOrder(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }]);
      const t = paid.tickets[0];
      assert.ok(t);
      const res = await transferReq(h.w.buyer.token, t.id, { to_email: h.w.buyer.email });
      assert.equal(res.status, 400);
      const paid2 = await paidOrder(other.w.buyer.token, other.w.event.id, [{ ticket_type_id: other.w.tt.id, quantity: 1 }]);
      const t2 = paid2.tickets[0];
      assert.ok(t2);
      await transfer(other.w.buyer.token, t2.id, (await recipient()).email);
      await waitAt(other.rx, other.path, 1, "order.paid");
      await quiet(3000);
      assert.equal(at(h.rx, h.path, TYPE).length, 0, "a refused transfer delivered ticket.transferred");
      assert.equal(at(other.rx, other.path, TYPE).length, 0, "a webhook subscribed only to order.paid got ticket.transferred");
    });
  });
});
