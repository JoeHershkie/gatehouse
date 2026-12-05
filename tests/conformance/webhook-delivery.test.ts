import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectIso, expectOk, expectStatus } from "./lib/http.ts";
import { addMember, order, payReq, refundReq, register, world } from "./lib/fixtures.ts";
import type { Event, Order, OrderBody, Ticket } from "./lib/fixtures.ts";
import { RETRY_BASE_S, at, createHook, deliveries, hooked, noCodes, paidFor, quiet, waitAt, waitDeliveries } from "./lib/hooks.ts";
import type { Hooked } from "./lib/hooks.ts";
import { pathOf, sign, startReceiver, WEBHOOKS_SKIP } from "./lib/webhooks.ts";
import type { Delivered } from "./lib/webhooks.ts";

const skip = WEBHOOKS_SKIP;

async function withHook(events: string[] | undefined, fn: (h: Hooked) => Promise<void>): Promise<void> {
  const h = await hooked(events);
  try {
    await fn(h);
  } finally {
    await h.rx.close();
  }
}

function only(list: Delivered[]): Delivered {
  assert.equal(list.length, 1, `expected exactly one delivery, got ${list.length}: ${list.map((d) => d.raw.slice(0, 200)).join(" | ")}`);
  const d = list[0];
  assert.ok(d);
  return d;
}

function checkEnvelope(d: Delivered, type: string): void {
  assert.equal(d.method, "POST");
  assert.match(String(d.headers["content-type"] ?? ""), /^application\/json/);
  const parsed = JSON.parse(d.raw) as Record<string, unknown>;
  for (const k of ["id", "type", "created_at", "data"]) assert.ok(k in parsed, `delivery body lacks ${k}: ${d.raw.slice(0, 300)}`);
  assert.equal(typeof parsed.id, "string");
  assert.ok((parsed.id as string).length > 0);
  assert.equal(parsed.type, type);
  expectIso(parsed.created_at, "delivery created_at");
  assert.equal(typeof parsed.data, "object");
  assert.ok(parsed.data !== null);
}

function checkIn(h: Hooked, code: string) {
  return api<{ ticket: Ticket }>("POST", `/api/orgs/${h.w.org.id}/events/${h.w.event.id}/check-in`, { token: h.w.staff.token, body: { code } });
}

describe("webhook event types", () => {
  test("C-498 C-503 C-504 C-507 paying an order delivers order.paid as POST {id, type, created_at, data: {order}}", { skip }, async () => {
    await withHook(undefined, async (h) => {
      const paid = await paidFor(h.w, 2);
      const d = only(await waitAt(h.rx, h.path, 1, "order.paid"));
      checkEnvelope(d, "order.paid");
      const o = (d.body.data as { order?: Order }).order;
      assert.ok(o, `data.order missing: ${d.raw.slice(0, 300)}`);
      const fresh = expectOk(await api<OrderBody>("GET", `/api/orders/${paid.order.id}`, { token: h.w.buyer.token }));
      assert.equal(o.id, fresh.order.id);
      assert.equal(o.status, "paid");
      assert.equal(o.total_cents, fresh.order.total_cents);
      assert.equal(o.event_id, h.w.event.id);
      assert.equal(o.user_id, h.w.buyer.user.id);
    });
  });

  test("C-499 C-504 C-507 a refund delivers order.refunded with the order", { skip }, async () => {
    await withHook(["order.refunded"], async (h) => {
      const paid = await paidFor(h.w, 2);
      const t = paid.tickets[0];
      assert.ok(t);
      const r = expectOk(await refundReq(h.w.owner.token, h.w.org.id, paid.order.id, [t.id]), 201);
      const d = only(await waitAt(h.rx, h.path, 1, "order.refunded"));
      checkEnvelope(d, "order.refunded");
      const o = (d.body.data as { order?: Order }).order;
      assert.ok(o, `data.order missing: ${d.raw.slice(0, 300)}`);
      assert.equal(o.id, paid.order.id);
      assert.equal(o.status, r.order.status);
      noCodes(d.raw, paid.tickets.map((x) => x.code));
    });
  });

  test("C-500 C-504 C-507 C-508 a check-in delivers ticket.checked_in with the ticket and no code", { skip }, async () => {
    await withHook(["ticket.checked_in"], async (h) => {
      const paid = await paidFor(h.w);
      const t = paid.tickets[0];
      assert.ok(t?.code, "the buyer sees the ticket code");
      const res = expectOk(await checkIn(h, t.code));
      const d = only(await waitAt(h.rx, h.path, 1, "ticket.checked_in"));
      checkEnvelope(d, "ticket.checked_in");
      const ticket = (d.body.data as { ticket?: Record<string, unknown> }).ticket;
      assert.ok(ticket, `data.ticket missing: ${d.raw.slice(0, 300)}`);
      assert.equal(ticket.id, t.id);
      assert.equal(ticket.status, "checked_in");
      assert.equal(ticket.checked_in_at, res.ticket.checked_in_at);
      assert.ok(!("code" in ticket), "ticket.checked_in carries the ticket code");
      noCodes(d.raw, [t.code]);
    });
  });

  test("C-501 C-504 C-507 a waitlist promotion delivers waitlist.promoted with the promoted order", { skip }, async () => {
    const h = await hooked(["waitlist.promoted"], { tt: { quantity: 1, price_cents: 1500 } });
    try {
      const held = await order(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }]);
      const waiter = await register();
      expectStatus(await api("POST", `/api/events/${h.w.event.id}/ticket-types/${h.w.tt.id}/waitlist`, { token: waiter.token }), 201);
      expectOk(await api("POST", `/api/orders/${held.order.id}/cancel`, { token: h.w.buyer.token }));
      const d = only(await waitAt(h.rx, h.path, 1, "waitlist.promoted"));
      checkEnvelope(d, "waitlist.promoted");
      const o = (d.body.data as { order?: Order }).order;
      assert.ok(o, `data.order missing: ${d.raw.slice(0, 300)}`);
      assert.equal(o.user_id, waiter.user.id);
      assert.equal(o.status, "pending");
      assert.equal(o.event_id, h.w.event.id);
      assert.deepEqual(o.items.map((i) => [i.ticket_type_id, i.quantity]), [[h.w.tt.id, 1]]);
    } finally {
      await h.rx.close();
    }
  });

  test("C-502 C-504 C-507 cancelling an event delivers event.cancelled with the event", { skip }, async () => {
    await withHook(["event.cancelled"], async (h) => {
      const res = expectOk(await api<{ event: Event }>("POST", `/api/orgs/${h.w.org.id}/events/${h.w.event.id}/cancel`, { token: h.w.owner.token }));
      assert.equal(res.event.status, "cancelled");
      const d = only(await waitAt(h.rx, h.path, 1, "event.cancelled"));
      checkEnvelope(d, "event.cancelled");
      const e = (d.body.data as { event?: Event }).event;
      assert.ok(e, `data.event missing: ${d.raw.slice(0, 300)}`);
      assert.equal(e.id, h.w.event.id);
      assert.equal(e.status, "cancelled");
      assert.equal(e.org_id, h.w.org.id);
    });
  });

  test("C-508 order.paid never carries the issued ticket codes", { skip }, async () => {
    await withHook(["order.paid"], async (h) => {
      const paid = await paidFor(h.w, 3);
      assert.equal(paid.tickets.length, 3);
      const d = only(await waitAt(h.rx, h.path, 1, "order.paid"));
      noCodes(d.raw, paid.tickets.map((t) => t.code));
    });
  });

  test("C-508 a free order's order.paid carries no ticket codes", { skip }, async () => {
    const h = await hooked(["order.paid"], { tt: { price_cents: 0 } });
    try {
      const free = await order(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 2 }]);
      assert.equal(free.order.status, "paid");
      const d = only(await waitAt(h.rx, h.path, 1, "order.paid"));
      noCodes(d.raw, free.tickets.map((t) => t.code));
    } finally {
      await h.rx.close();
    }
  });
});

describe("webhook signing", () => {
  test("C-509 C-510 C-511 deliveries carry a Unix-seconds timestamp and an HMAC-SHA256 signature of timestamp.raw_body", { skip }, async () => {
    await withHook(["order.paid"], async (h) => {
      await paidFor(h.w);
      const d = only(await waitAt(h.rx, h.path, 1, "order.paid"));
      const ts = d.headers["x-gatehouse-timestamp"];
      const sig = d.headers["x-gatehouse-signature"];
      assert.equal(typeof ts, "string", "X-Gatehouse-Timestamp header missing");
      assert.equal(typeof sig, "string", "X-Gatehouse-Signature header missing");
      assert.match(ts as string, /^\d{10}$/, "timestamp is Unix seconds");
      assert.ok(Math.abs(Number(ts) - Date.now() / 1000) < 300, "timestamp is current");
      assert.match(sig as string, /^sha256=[0-9a-f]{64}$/);
      assert.equal(sig, sign(h.secret, ts as string, d.raw));
    });
  });

  test("C-511 each webhook signs with its own secret", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const u1 = rx.url();
      const u2 = rx.url();
      const a = await createHook(w.owner.token, w.org.id, u1, ["order.paid"]);
      const b = await createHook(w.owner.token, w.org.id, u2, ["order.paid"]);
      await paidFor(w);
      const d1 = only(await waitAt(rx, pathOf(u1), 1));
      const d2 = only(await waitAt(rx, pathOf(u2), 1));
      assert.equal(d1.headers["x-gatehouse-signature"], sign(a.secret, String(d1.headers["x-gatehouse-timestamp"]), d1.raw));
      assert.equal(d2.headers["x-gatehouse-signature"], sign(b.secret, String(d2.headers["x-gatehouse-timestamp"]), d2.raw));
      assert.notEqual(d1.headers["x-gatehouse-signature"], sign(b.secret, String(d1.headers["x-gatehouse-timestamp"]), d1.raw));
    } finally {
      await rx.close();
    }
  });
});

describe("webhook ids and exactly-once", () => {
  test("C-505 C-521 each triggering action gets its own id and exactly one delivery", { skip }, async () => {
    await withHook(["order.paid"], async (h) => {
      await paidFor(h.w);
      await paidFor(h.w);
      const got = await waitAt(h.rx, h.path, 2, "order.paid");
      await quiet(3000);
      const all = at(h.rx, h.path);
      assert.equal(all.length, 2, "exactly one delivery per payment");
      assert.notEqual(got[0]?.body.id, got[1]?.body.id);
      assert.notEqual((got[0]?.body.data as { order: Order }).order.id, (got[1]?.body.data as { order: Order }).order.id);
    });
  });

  test("C-521 paying twice produces one order.paid", { skip }, async () => {
    await withHook(["order.paid"], async (h) => {
      const o = await order(h.w.buyer.token, h.w.event.id, [{ ticket_type_id: h.w.tt.id, quantity: 1 }]);
      expectOk(await payReq(h.w.buyer.token, o.order.id));
      const again = await payReq(h.w.buyer.token, o.order.id);
      assert.equal(again.status, 409);
      await waitAt(h.rx, h.path, 1, "order.paid");
      await quiet(3000);
      assert.equal(at(h.rx, h.path).length, 1);
    });
  });

  test("C-505 C-506 C-515 a failed attempt is retried with the same id and the deliveries list shows both attempts", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const url = rx.url();
      const path = pathOf(url);
      rx.onPath(path, (_d, n, res) => {
        res.writeHead(n === 1 ? 500 : 200).end();
      });
      const { webhook } = await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
      await paidFor(w);
      const got = await waitAt(rx, path, 2, undefined, 20_000 + RETRY_BASE_S * 2000);
      assert.equal(got[0]?.body.id, got[1]?.body.id, "a retry keeps the payload id");
      assert.equal(got[0]?.body.type, got[1]?.body.type);
      const items = await waitDeliveries(w.owner.token, w.org.id, webhook.id, "two recorded attempts", (d) => d.length >= 2 && d.some((x) => x.status_code === 200));
      const codes = items.map((d) => d.status_code);
      assert.ok(codes.includes(500), `the failed attempt is recorded with status_code 500: ${JSON.stringify(items)}`);
      assert.ok(codes.includes(200));
      await quiet(RETRY_BASE_S * 2000 + 2000);
      assert.equal(at(rx, path).length, 2, "no attempt after a success");
    } finally {
      await rx.close();
    }
  });

  test("C-515 any non-2xx response is a failure and is retried", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const urls = [rx.url(), rx.url(), rx.url()];
      const codes = [404, 400, 503];
      urls.forEach((u, i) => rx.onPath(pathOf(u), (_d, n, res) => res.writeHead(n === 1 ? (codes[i] ?? 500) : 204).end()));
      for (const u of urls) await createHook(w.owner.token, w.org.id, u, ["order.paid"]);
      await paidFor(w);
      for (const u of urls) {
        const got = await waitAt(rx, pathOf(u), 2, undefined, 20_000 + RETRY_BASE_S * 2000);
        assert.equal(got[0]?.body.id, got[1]?.body.id);
      }
    } finally {
      await rx.close();
    }
  });

  test("C-516 C-518 a redirect is a failure and is never followed", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const url = rx.url();
      const elsewhere = rx.url();
      const path = pathOf(url);
      rx.onPath(path, (_d, n, res) => {
        if (n === 1) res.writeHead(302, { location: elsewhere }).end();
        else res.writeHead(200).end();
      });
      const { webhook } = await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
      await paidFor(w);
      const got = await waitAt(rx, path, 2, undefined, 20_000 + RETRY_BASE_S * 2000);
      assert.equal(got[0]?.body.id, got[1]?.body.id, "the redirect counted as a failure and was retried");
      assert.equal(rx.received.filter((d) => d.path === pathOf(elsewhere)).length, 0, "the redirect target was called");
      const items = await waitDeliveries(w.owner.token, w.org.id, webhook.id, "two recorded attempts", (d) => d.length >= 2);
      assert.ok(items.some((d) => d.status_code === 302), `the redirect attempt is recorded with its 302: ${JSON.stringify(items)}`);
    } finally {
      await rx.close();
    }
  });

  test("C-517 C-495 no response within 5 seconds is a failure recorded with status_code null", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const url = rx.url();
      const path = pathOf(url);
      rx.onPath(path, (_d, n, res) => {
        if (n === 1) setTimeout(() => res.writeHead(200).end(), 8000).unref();
        else res.writeHead(200).end();
      });
      const { webhook } = await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
      await paidFor(w);
      const got = await waitAt(rx, path, 2, undefined, 30_000 + RETRY_BASE_S * 2000);
      const first = got[0];
      const second = got[1];
      assert.ok(first && second);
      assert.equal(first.body.id, second.body.id);
      const gap = (second.at - first.at) / 1000;
      assert.ok(gap >= 4.5, `the retry came ${gap}s after the first attempt, before the 5 s timeout`);
      assert.ok(gap <= 5 + RETRY_BASE_S + 6, `the retry came ${gap}s after the first attempt`);
      const items = await waitDeliveries(w.owner.token, w.org.id, webhook.id, "the timed-out attempt", (d) => d.length >= 2);
      assert.ok(items.some((d) => d.status_code === null), `the timed-out attempt has status_code null: ${JSON.stringify(items)}`);
    } finally {
      await rx.close();
    }
  });

  test("C-495 an unreachable receiver records attempts with status_code null", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    const url = rx.url();
    await rx.close();
    const { webhook } = await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
    await paidFor(w);
    const items = await waitDeliveries(w.owner.token, w.org.id, webhook.id, "an attempt to an unreachable receiver", (d) => d.length >= 1);
    for (const d of items) assert.equal(d.status_code, null);
  });
});

describe("webhook subscriptions", () => {
  test("C-522 only webhooks subscribed to the type are called", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const paidUrl = rx.url();
      const refundUrl = rx.url();
      const bothUrl = rx.url();
      await createHook(w.owner.token, w.org.id, paidUrl, ["order.paid"]);
      await createHook(w.owner.token, w.org.id, refundUrl, ["order.refunded", "event.cancelled"]);
      await createHook(w.owner.token, w.org.id, bothUrl, ["order.paid", "order.refunded"]);
      await paidFor(w);
      await waitAt(rx, pathOf(paidUrl), 1, "order.paid");
      await waitAt(rx, pathOf(bothUrl), 1, "order.paid");
      await quiet(3000);
      assert.equal(at(rx, pathOf(refundUrl)).length, 0, "a webhook not subscribed to order.paid was called");
      assert.equal(at(rx, pathOf(paidUrl)).length, 1);
      assert.equal(at(rx, pathOf(bothUrl)).length, 1);
    } finally {
      await rx.close();
    }
  });

  test("C-522 another org's webhooks are never called for this org's actions", { skip }, async () => {
    const a = await world();
    const b = await world();
    const rx = await startReceiver();
    try {
      const mine = rx.url();
      const theirs = rx.url();
      await createHook(a.owner.token, a.org.id, mine, ["order.paid"]);
      await createHook(b.owner.token, b.org.id, theirs, ["order.paid", "order.refunded", "ticket.checked_in", "waitlist.promoted", "event.cancelled"]);
      await paidFor(a);
      await waitAt(rx, pathOf(mine), 1, "order.paid");
      await quiet(3000);
      assert.equal(at(rx, pathOf(theirs)).length, 0);
    } finally {
      await rx.close();
    }
  });

  test("C-522 a buyer who is staff elsewhere does not trigger that org's webhooks", { skip }, async () => {
    const a = await world();
    const b = await world();
    await addMember(b.owner.token, b.org.id, a.buyer.email, "staff");
    const rx = await startReceiver();
    try {
      const theirs = rx.url();
      await createHook(b.owner.token, b.org.id, theirs, ["order.paid"]);
      await paidFor(a);
      await quiet(3000);
      assert.equal(at(rx, pathOf(theirs)).length, 0);
    } finally {
      await rx.close();
    }
  });
});

describe("asynchronous delivery", () => {
  test("C-512 C-513 a slow receiver does not slow the request that triggered it", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const url = rx.url();
      rx.onPath(pathOf(url), (_d, _n, res) => {
        setTimeout(() => res.writeHead(200).end(), 7000).unref();
      });
      await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
      const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
      const paid = await payReq(w.buyer.token, o.order.id);
      expectStatus(paid, 200);
      assert.ok(paid.ms < 2000, `pay took ${Math.round(paid.ms)} ms while the receiver was hanging`);
      await waitAt(rx, pathOf(url), 1, "order.paid");
    } finally {
      await rx.close();
    }
  });

  test("C-512 C-514 a failing or unreachable receiver does not fail the request that triggered it", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const failing = rx.url();
      rx.onPath(pathOf(failing), (_d, _n, res) => res.writeHead(500).end("boom"));
      const dead = await startReceiver();
      const deadUrl = dead.url();
      await dead.close();
      const all = ["order.paid", "order.refunded", "ticket.checked_in", "event.cancelled"];
      await createHook(w.owner.token, w.org.id, failing, all);
      await createHook(w.owner.token, w.org.id, deadUrl, all);
      const paid = await paidFor(w, 2);
      const t0 = paid.tickets[0];
      const t1 = paid.tickets[1];
      assert.ok(t0?.code && t1);
      expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, { token: w.staff.token, body: { code: t0.code } }));
      expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, [t1.id]), 201);
      expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
      await waitAt(rx, pathOf(failing), 1, "order.paid");
    } finally {
      await rx.close();
    }
  });

  test("C-494 C-496 successful attempts are listed with their numeric status_code", { skip }, async () => {
    const w = await world();
    const rx = await startReceiver();
    try {
      const url = rx.url();
      rx.onPath(pathOf(url), (_d, _n, res) => res.writeHead(202).end());
      const { webhook } = await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
      await paidFor(w);
      const items = await waitDeliveries(w.owner.token, w.org.id, webhook.id, "the accepted attempt", (d) => d.length >= 1);
      assert.equal(items.length, 1);
      assert.equal(items[0]?.status_code, 202);
      expectIso(items[0]?.created_at, "delivery.created_at");
      assert.deepEqual(await deliveries(w.owner.token, w.org.id, webhook.id), items);
    } finally {
      await rx.close();
    }
  });
});
