import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import type { Page } from "../lib/http.ts";
import { addMember, order, paidOrder, register, world } from "../lib/fixtures.ts";
import type { Account, World } from "../lib/fixtures.ts";
import { csvText, importCsv } from "../lib/files.ts";
import { createPromo } from "../lib/promos.ts";
import { labels, seatMapPath, seatedWorld } from "../lib/seats.ts";
import { addTeamMember, createTeam } from "../lib/teams.ts";

interface Item {
  id?: string;
  label?: string;
  created_at?: string;
  user?: { id: string };
}

function itemKey(it: Item): string {
  return it.id ?? it.user?.id ?? it.label ?? JSON.stringify(it);
}

function withQuery(path: string, q: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${q}`;
}

async function walk(path: string, token: string | undefined, limit: number): Promise<Item[]> {
  const out: Item[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 200; i++) {
    const q: string = `limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = expectOk(await api<Page<Item>>("GET", withQuery(path, q), { token }));
    assert.ok(Array.isArray(page.items), `${path}: items must be an array`);
    assert.ok(page.items.length <= limit, `${path}: a page of ${page.items.length} items exceeds limit=${limit}`);
    out.push(...page.items);
    cursor = page.next_cursor;
    if (cursor === null) return out;
    assert.equal(typeof cursor, "string", `${path}: next_cursor must be a string or null`);
  }
  return assert.fail(`${path}: pagination did not end`);
}

async function onePage(path: string, token: string | undefined): Promise<Item[]> {
  const page = expectOk(await api<Page<Item>>("GET", withQuery(path, "limit=100"), { token }));
  assert.equal(page.next_cursor, null, `${path}: every item fits one page of 100 here`);
  return page.items;
}

function noDuplicates(items: Item[], what: string): void {
  const keys = items.map(itemKey);
  assert.equal(new Set(keys).size, keys.length, `${what}: an item came back twice: ${keys.join(", ")}`);
}

function oldestFirst(items: Item[], what: string): void {
  for (let i = 1; i < items.length; i++) {
    const a = Date.parse(items[i - 1]?.created_at ?? "");
    const b = Date.parse(items[i]?.created_at ?? "");
    assert.ok(a <= b, `${what}: item ${i} (${String(items[i]?.created_at)}) comes before item ${i - 1} (${String(items[i - 1]?.created_at)})`);
  }
}

async function sameWalk(path: string, token: string | undefined, expected: number, what: string): Promise<void> {
  const all = await onePage(path, token);
  assert.equal(all.length, expected, `${what}: one page holds ${all.length} items, expected ${expected}`);
  for (const limit of [1, 3, 4]) {
    const walked = await walk(path, token, limit);
    noDuplicates(walked, `${what} walked with limit=${limit}`);
    assert.deepEqual(walked.map(itemKey), all.map(itemKey), `${what}: walking with limit=${limit} must give every item once, in the one-page order`);
  }
}

async function concurrentOrders(): Promise<World> {
  const w = await world({ tt: { quantity: 100 } });
  const made = await Promise.all(Array.from({ length: 12 }, () => order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }])));
  await Promise.all(made.map((o) => api("POST", `/api/orders/${o.order.id}/pay`, { token: w.buyer.token, body: { card_number: "4242424242424242" } })));
  return w;
}

interface Extra {
  w: World;
  path: string;
  name: string;
  token: string | undefined;
}

async function extraLists(): Promise<Extra[]> {
  const s = await seatedWorld(labels(3));
  const w: World = s;
  await createPromo(w.owner.token, w.org.id, w.event.id);
  const team = await createTeam(w.owner.token, w.org.id);
  await addTeamMember(w.owner.token, w.org.id, team.id, w.staff.user.id, "member");
  const hook = expectOk(
    await api<{ webhook: { id: string } }>("POST", `/api/orgs/${w.org.id}/webhooks`, {
      token: w.owner.token,
      body: { url: "https://hooks.gatehouse-test.example/edge", events: ["order.paid"] },
    }),
    201,
  ).webhook.id;
  return [
    { w, name: "webhook deliveries", path: `/api/orgs/${w.org.id}/webhooks/${hook}/deliveries`, token: w.owner.token },
    { w, name: "teams", path: `/api/orgs/${w.org.id}/teams`, token: w.staff.token },
    { w, name: "team members", path: `/api/orgs/${w.org.id}/teams/${team.id}/members`, token: w.staff.token },
    { w, name: "promo codes", path: `/api/orgs/${w.org.id}/events/${w.event.id}/promo-codes`, token: w.staff.token },
    { w, name: "seat map", path: seatMapPath(w.event.id, s.seated.id), token: undefined },
    { w, name: "public events", path: "/api/events", token: undefined },
  ];
}

describe("pagination edges", { concurrency: true }, () => {
  test("C-092 orders, ledger entries and tickets created at the same moment come back in created_at order", async () => {
    const w = await concurrentOrders();
    const bad: string[] = [];
    for (const [path, token] of [
      ["/api/me/orders", w.buyer.token],
      [`/api/orgs/${w.org.id}/orders`, w.owner.token],
      [`/api/orgs/${w.org.id}/ledger`, w.owner.token],
      ["/api/me/tickets", w.buyer.token],
      [`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.owner.token],
    ] as const) {
      const all = await onePage(path, token);
      assert.equal(all.length, 12, `${path}: twelve items`);
      try {
        oldestFirst(all, path);
      } catch (e) {
        bad.push(e instanceof Error ? e.message : String(e));
      }
    }
    assert.deepEqual(bad, [], "every list must come back oldest first by created_at");
  });

  test("C-090 C-091 tickets issued together (ties on created_at) page with no duplicates or gaps in attendees and my tickets", async () => {
    const w = await world({ tt: { quantity: 50, max_per_order: 20 } });
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 10 }]);
    await sameWalk(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token, 10, "attendees of one 10-ticket order");
    await sameWalk("/api/me/tickets", w.buyer.token, 10, "my tickets from one 10-ticket order");
  });

  test("C-090 C-091 orders and ledger entries created at the same moment page with no duplicates or gaps", async () => {
    const w = await concurrentOrders();
    await sameWalk("/api/me/orders", w.buyer.token, 12, "my orders created concurrently");
    await sameWalk(`/api/orgs/${w.org.id}/orders`, w.owner.token, 12, "org orders created concurrently");
    await sameWalk(`/api/orgs/${w.org.id}/ledger`, w.owner.token, 12, "ledger entries written concurrently");
  });

  test("C-088 C-090 C-092 removing an item already seen does not make the next page skip one", async () => {
    const w = await world();
    const extra: Account[] = [];
    for (let i = 0; i < 3; i++) {
      const a = await register({ name: `Paged Member ${i}` });
      await addMember(w.owner.token, w.org.id, a.email, "staff");
      extra.push(a);
    }
    const path = `/api/orgs/${w.org.id}/members`;
    const before = await onePage(path, w.owner.token);
    assert.equal(before.length, 5, "owner, staff and three more members");
    const first = expectOk(await api<Page<Item>>("GET", `${path}?limit=2`, { token: w.owner.token }));
    assert.equal(first.items.length, 2);
    assert.ok(first.next_cursor, "a first page of 2 out of 5 has a next_cursor");
    const seen = first.items[1];
    assert.ok(seen?.user, "the second member on the first page");
    expectStatus204(await api("DELETE", `/api/orgs/${w.org.id}/members/${seen.user.id}`, { token: w.owner.token }));
    const rest: Item[] = [];
    let cursor: string | null = first.next_cursor;
    for (let i = 0; i < 10 && cursor; i++) {
      const page: Page<Item> = expectOk(await api<Page<Item>>("GET", `${path}?limit=2&cursor=${encodeURIComponent(cursor)}`, { token: w.owner.token }));
      rest.push(...page.items);
      cursor = page.next_cursor;
    }
    const expected = before.slice(2).map(itemKey);
    assert.deepEqual(rest.map(itemKey), expected, "the pages after the cursor hold exactly the members after the ones already seen");
  });

  test("C-088 C-091 C-095 a cursor whose remaining items were all removed returns an empty last page, not a 400", async () => {
    const w = await world();
    const a = await register();
    await addMember(w.owner.token, w.org.id, a.email, "staff");
    const path = `/api/orgs/${w.org.id}/members`;
    const first = expectOk(await api<Page<Item>>("GET", `${path}?limit=2`, { token: w.owner.token }));
    assert.ok(first.next_cursor, "owner and staff on page one, one member left");
    expectStatus204(await api("DELETE", `/api/orgs/${w.org.id}/members/${a.user.id}`, { token: w.owner.token }));
    const past = expectOk(await api<Page<Item>>("GET", `${path}?limit=2&cursor=${encodeURIComponent(first.next_cursor)}`, { token: w.owner.token }));
    assert.deepEqual(past.items, [], "nothing is left after the cursor");
    assert.equal(past.next_cursor, null, "the empty page is the last page");
  });

  test("C-088 C-090 C-092 an item added during a walk appears once, at the end", async () => {
    const w = await world({ tt: { quantity: 100 } });
    for (let i = 0; i < 3; i++) await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const path = "/api/me/orders";
    const first = expectOk(await api<Page<Item>>("GET", `${path}?limit=2`, { token: w.buyer.token }));
    assert.ok(first.next_cursor);
    const added = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const rest = await walkFrom(path, w.buyer.token, 2, first.next_cursor);
    const all = [...first.items, ...rest].map(itemKey);
    assert.equal(new Set(all).size, all.length, `no order twice: ${all.join(", ")}`);
    assert.equal(all.length, 4, "the three orders and the one added during the walk");
    assert.equal(all[3], added.order.id, "the newest order comes last");
  });

  test("C-429 C-449 C-085 C-088 a ?q= search pages through only its matches, with no duplicates or gaps", async () => {
    const w = await world({ tt: { quantity: 50, name: "General" } });
    const rows: string[][] = [];
    for (let i = 0; i < 7; i++) rows.push([`row${i}-${w.org.slug}@example.com`, i % 2 === 0 ? `Needle Person ${i}` : `Other Person ${i}`, "General"]);
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)));
    assert.equal(res.imported, 7);
    const path = `/api/orgs/${w.org.id}/events/${w.event.id}/attendees?q=needle`;
    const all = await onePage(path, w.staff.token);
    assert.equal(all.length, 4, "rows 0, 2, 4 and 6 match");
    for (const limit of [1, 3]) {
      const walked = await walk(path, w.staff.token, limit);
      assert.deepEqual(walked.map(itemKey), all.map(itemKey), `walking ?q=needle with limit=${limit} gives the same 4 matches`);
    }
  });

  test("C-094 C-087 C-093 C-095 lists outside the every-list sweep: limit 0 and -1 are 400, a forged cursor is 400, a limit over 100 is 100", async () => {
    for (const r of await extraLists()) {
      for (const lim of ["0", "-1", "-100"]) expectError(await api("GET", withQuery(r.path, `limit=${lim}`), { token: r.token }), 400, "validation_error");
      for (const cur of ["forged", "eyJpZCI6IjEifQ", "0"]) expectError(await api("GET", withQuery(r.path, `cursor=${cur}`), { token: r.token }), 400, "validation_error");
      const capped = expectOk(await api<Page<Item>>("GET", withQuery(r.path, "limit=101"), { token: r.token }));
      const hundred = expectOk(await api<Page<Item>>("GET", withQuery(r.path, "limit=100"), { token: r.token }));
      assert.deepEqual(capped.items.map(itemKey), hundred.items.map(itemKey), `${r.name}: limit=101 behaves as limit=100`);
      assert.ok(capped.items.length <= 100, `${r.name}: a page never holds more than 100 items`);
      const dflt = expectOk(await api<Page<Item>>("GET", r.path, { token: r.token }));
      assert.ok(Array.isArray(dflt.items) && (dflt.next_cursor === null || typeof dflt.next_cursor === "string"), `${r.name}: {items, next_cursor}`);
    }
  });

  test("C-094 a limit under 1 that is not a whole number (0.5, -0.5) is 400", async () => {
    const w = await world();
    for (const path of [`/api/orgs/${w.org.id}/members`, "/api/events", "/api/me/orders"]) {
      for (const lim of ["0.5", "-0.5", "-0"]) {
        expectError(await api("GET", withQuery(path, `limit=${lim}`), { token: w.owner.token }), 400, "validation_error");
      }
    }
  });

  test("C-085 C-556 a limit that is not a number never gives a 5xx", async () => {
    const w = await world();
    for (const path of [`/api/orgs/${w.org.id}/members`, "/api/events", "/api/me/tickets", `/api/orgs/${w.org.id}/ledger`]) {
      for (const lim of ["abc", "1.5", "", "1e2", "0x10", "99999999999999999999", "%00", "[]"]) {
        const res = await api("GET", withQuery(path, `limit=${lim}`), { token: w.owner.token });
        assert.ok(res.status < 500, `${res.req}: limit=${lim} gave ${res.status} ${res.text.slice(0, 200)}`);
        if (res.status >= 400) expectError(res, res.status);
      }
    }
  });

  test("C-086 the default page holds 50 items when more exist, with a next_cursor", async () => {
    const w = await world({ tt: { quantity: 100, max_per_order: 60 } });
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 51 }]);
    for (const [path, token] of [
      [`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token],
      ["/api/me/tickets", w.buyer.token],
    ] as const) {
      const page = expectOk(await api<Page<Item>>("GET", path, { token }));
      assert.equal(page.items.length, 50, `${path}: the default limit is 50`);
      assert.equal(typeof page.next_cursor, "string", `${path}: a 51st item means a next_cursor`);
      const next = expectOk(await api<Page<Item>>("GET", `${path}?cursor=${encodeURIComponent(page.next_cursor ?? "")}`, { token }));
      assert.equal(next.items.length, 1, `${path}: the second default page holds the 51st item`);
      assert.equal(next.next_cursor, null);
    }
  });
});

async function walkFrom(path: string, token: string, limit: number, start: string): Promise<Item[]> {
  const out: Item[] = [];
  let cursor: string | null = start;
  for (let i = 0; i < 50 && cursor; i++) {
    const page: Page<Item> = expectOk(await api<Page<Item>>("GET", `${path}?limit=${limit}&cursor=${encodeURIComponent(cursor)}`, { token }));
    out.push(...page.items);
    cursor = page.next_cursor;
  }
  return out;
}

function expectStatus204(res: { status: number; req: string; text: string }): void {
  assert.equal(res.status, 204, `${res.req}: expected 204, got ${res.status} ${res.text.slice(0, 200)}`);
}
