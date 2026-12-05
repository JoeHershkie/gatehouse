import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { addMember, createEvent, createTicketType, order, paidOrder, publish, register, world } from "./lib/fixtures.ts";
import type { World } from "./lib/fixtures.ts";

interface Item {
  id?: string;
  created_at?: string;
  user?: { id: string };
}

interface ListRoute {
  name: string;
  path: string;
  token: string | undefined;
  expected: string[];
}

interface Setup {
  w: World;
  routes: ListRoute[];
  hookId: string;
}

let setup: Setup;

function itemKey(it: Item): string {
  return it.id ?? it.user?.id ?? JSON.stringify(it);
}

async function build(): Promise<Setup> {
  const w = await world();
  const o = w.org.id;
  const extraEvents: string[] = [w.event.id];
  for (let i = 0; i < 2; i++) {
    const ev = await createEvent(w.owner.token, o, { title: `Paged ${i}` });
    await createTicketType(w.owner.token, o, ev.id);
    await publish(w.owner.token, o, ev.id);
    extraEvents.push(ev.id);
  }
  const third = await register();
  await addMember(w.owner.token, o, third.email, "staff");
  const orders: string[] = [];
  for (let i = 0; i < 3; i++) orders.push((await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])).order.id);
  const pendingId = (await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])).order.id;
  const hooks: string[] = [];
  for (let i = 0; i < 3; i++) {
    const h = expectOk(
      await api<{ webhook: { id: string } }>("POST", `/api/orgs/${o}/webhooks`, {
        token: w.owner.token,
        body: { url: `http://93.184.215.14/hook-${i}`, events: ["event.cancelled"] },
      }),
      201,
    );
    hooks.push(h.webhook.id);
  }
  const routes: ListRoute[] = [
    { name: "org events", path: `/api/orgs/${o}/events`, token: w.owner.token, expected: extraEvents },
    { name: "public events by org", path: `/api/events?org=${w.org.slug}`, token: undefined, expected: extraEvents },
    { name: "members", path: `/api/orgs/${o}/members`, token: w.owner.token, expected: [w.owner.user.id, w.staff.user.id, third.user.id] },
    { name: "my orders", path: "/api/me/orders", token: w.buyer.token, expected: [...orders, pendingId] },
    { name: "my tickets", path: "/api/me/tickets", token: w.buyer.token, expected: [] },
    { name: "org orders", path: `/api/orgs/${o}/orders`, token: w.owner.token, expected: [...orders, pendingId] },
    { name: "ledger", path: `/api/orgs/${o}/ledger`, token: w.owner.token, expected: [] },
    { name: "attendees", path: `/api/orgs/${o}/events/${w.event.id}/attendees`, token: w.staff.token, expected: [] },
    { name: "webhooks", path: `/api/orgs/${o}/webhooks`, token: w.owner.token, expected: hooks },
    { name: "orgs", path: "/api/orgs", token: w.owner.token, expected: [o] },
  ];
  return { w, routes, hookId: hooks[0] ?? "" };
}

function withQuery(path: string, q: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${q}`;
}

async function walk(r: ListRoute, limit: number): Promise<Item[]> {
  const out: Item[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const q: string = `limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = expectOk(await api<Page<Item>>("GET", withQuery(r.path, q), { token: r.token }));
    assert.ok(Array.isArray(page.items), `${r.name}: items must be an array`);
    assert.ok(page.items.length <= limit, `${r.name}: page of ${page.items.length} exceeds limit ${limit}`);
    out.push(...page.items);
    cursor = page.next_cursor;
    if (cursor === null) return out;
    assert.equal(typeof cursor, "string", `${r.name}: next_cursor must be a string or null`);
  }
  return assert.fail(`${r.name}: pagination did not end`);
}

describe("pagination on every list route", () => {
  before(async () => {
    setup = await build();
  });

  test("C-085 C-088 C-089 C-090 C-091 every list walks page by page with limit=1 to the same items as one page", async () => {
    for (const r of setup.routes) {
      const all = expectOk(await api<Page<Item>>("GET", withQuery(r.path, "limit=100"), { token: r.token }));
      assert.equal(all.next_cursor, null, `${r.name}: a single page holding everything ends with next_cursor null`);
      const walked = await walk(r, 1);
      assert.deepEqual(walked.map(itemKey), all.items.map(itemKey), `${r.name}: walking with limit=1 must give the same items in the same order`);
      assert.equal(new Set(walked.map(itemKey)).size, walked.length, `${r.name}: an item repeated across pages`);
    }
  });

  test("C-092 every list returns items oldest first", async () => {
    for (const r of setup.routes) {
      const items = (await walk(r, 2)).map((it) => ({ key: itemKey(it), at: it.created_at }));
      const known = items.filter((it) => r.expected.includes(it.key)).map((it) => it.key);
      assert.deepEqual(known, r.expected.filter((id) => known.includes(id)), `${r.name}: items out of creation order`);
      assert.ok(r.expected.every((id) => known.includes(id)), `${r.name}: expected items missing`);
      const times = items.map((it) => (it.at ? Date.parse(it.at) : NaN)).filter((t) => !Number.isNaN(t));
      assert.deepEqual(times, [...times].sort((a, b) => a - b), `${r.name}: created_at must not decrease`);
    }
  });

  test("C-094 a limit under 1 is 400 validation_error on every list", async () => {
    const routes = [...setup.routes, { name: "deliveries", path: `/api/orgs/${setup.w.org.id}/webhooks/${setup.hookId}/deliveries`, token: setup.w.owner.token, expected: [] }];
    for (const r of routes) {
      for (const lim of ["0", "-1"]) expectError(await api("GET", withQuery(r.path, `limit=${lim}`), { token: r.token }), 400, "validation_error");
    }
  });

  test("C-095 a cursor the server did not issue is 400 validation_error on every list", async () => {
    const routes = [...setup.routes, { name: "deliveries", path: `/api/orgs/${setup.w.org.id}/webhooks/${setup.hookId}/deliveries`, token: setup.w.owner.token, expected: [] }];
    for (const r of routes) {
      for (const bad of ["garbage", "MTIz", "null"]) {
        expectError(await api("GET", withQuery(r.path, `cursor=${bad}`), { token: r.token }), 400, "validation_error");
      }
    }
  });

  test("C-087 C-093 a limit over 100 is treated as 100 on every list", async () => {
    for (const r of setup.routes) {
      const capped = expectOk(await api<Page<Item>>("GET", withQuery(r.path, "limit=1000"), { token: r.token }));
      const hundred = expectOk(await api<Page<Item>>("GET", withQuery(r.path, "limit=100"), { token: r.token }));
      assert.deepEqual(capped.items.map(itemKey), hundred.items.map(itemKey), `${r.name}: limit=1000 must behave as limit=100`);
    }
  });

  test("C-086 C-093 the public event list defaults to 50 items and caps at 100", async () => {
    const def = expectOk(await api<Page<Item>>("GET", "/api/events"));
    const big = expectOk(await api<Page<Item>>("GET", "/api/events?limit=500"));
    assert.ok(def.items.length <= 50, `default page has ${def.items.length} items`);
    assert.ok(big.items.length <= 100, `limit=500 page has ${big.items.length} items`);
    if (big.items.length > 50) {
      assert.equal(def.items.length, 50);
      assert.equal(typeof def.next_cursor, "string");
    }
  });

  test("C-090 C-091 a cursor walk of the public list ends with next_cursor null", async () => {
    const r: ListRoute = { name: "public events", path: `/api/events?org=${setup.w.org.slug}`, token: undefined, expected: [] };
    const first = expectOk(await api<Page<Item>>("GET", withQuery(r.path, "limit=2")));
    assert.equal(first.items.length, 2);
    assert.equal(typeof first.next_cursor, "string");
    const second = expectOk(await api<Page<Item>>("GET", withQuery(r.path, `limit=2&cursor=${encodeURIComponent(first.next_cursor ?? "")}`)));
    assert.equal(second.items.length, 1);
    assert.equal(second.next_cursor, null);
  });
});
