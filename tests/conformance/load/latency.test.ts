import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk } from "../lib/http.ts";
import type { Page, Res } from "../lib/http.ts";
import { createEvent, createOrg, createTicketType, key, ledger, publish, register } from "../lib/fixtures.ts";
import type { Account, Event, OrderBody } from "../lib/fixtures.ts";

const CLIENTS = 50;
const EVENTS = 100;
const PAID_ORDERS = 5000;
const TICKETS_PER_ORDER = 2;
const MEASURE_MS = Number(process.env.CONFORMANCE_LOAD_SECONDS || 20) * 1000;
const P95_MS = 500;

interface Seed {
  owner: Account;
  orgId: string;
  big: Event;
  buyEvent: Event;
  buyTtId: string;
  buyers: Account[];
  orderIds: string[];
}

let stop = false;

async function pool<T>(n: number, total: number, work: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = new Array<T>(total);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (!stop) {
        const i = next++;
        if (i >= total) return;
        try {
          out[i] = await work(i);
        } catch (e) {
          stop = true;
          throw e;
        }
      }
    }),
  );
  return out;
}

async function seed(): Promise<Seed> {
  const owner = await register({ name: "Load Owner" });
  const org = await createOrg(owner.token, "Load Org");
  const events = await pool(CLIENTS, EVENTS, async (i) => {
    const ev = await createEvent(owner.token, org.id, { title: `Load event ${i}` });
    const tt = await createTicketType(owner.token, org.id, ev.id, { quantity: 1_000_000, price_cents: 1000, max_per_order: 10 });
    await publish(owner.token, org.id, ev.id);
    return { ev, tt };
  });
  const [bigE, buyE] = [events[0], events[1]];
  assert.ok(bigE && buyE);
  const buyers = await pool(CLIENTS, CLIENTS, (i) => register({ name: `Load Buyer ${i}` }));
  const orderIds = await pool(CLIENTS, PAID_ORDERS, async (i) => {
    const b = buyers[i % CLIENTS] as Account;
    for (let attempt = 0; attempt < 5; attempt++) {
      const o = expectOk(
        await api<OrderBody>("POST", `/api/events/${bigE.ev.id}/orders`, {
          token: b.token,
          idem: key(),
          body: { items: [{ ticket_type_id: bigE.tt.id, quantity: TICKETS_PER_ORDER }] },
        }),
        201,
      );
      const paid = await api<OrderBody>("POST", `/api/orders/${o.order.id}/pay`, { token: b.token, body: { card_number: "4242424242424242" } });
      if (paid.status === 409 && paid.err?.code === "invalid_order_state") continue;
      expectOk(paid);
      return o.order.id;
    }
    return assert.fail("five orders in a row expired before they could be paid; ORDER_HOLD_SECONDS is too short for this machine");
  });
  return { owner, orgId: org.id, big: bigE.ev, buyEvent: buyE.ev, buyTtId: buyE.tt.id, buyers, orderIds };
}

type RouteName = "events" | "event" | "order" | "orgOrders" | "attendees" | "ledger" | "create";

interface Measured {
  seed: Seed;
  samples: Map<RouteName, number[]>;
  errors: string[];
}

function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(s.length * 0.95) - 1)] ?? Number.POSITIVE_INFINITY;
}

async function measure(): Promise<Measured> {
  const s = await seed();
  const samples = new Map<RouteName, number[]>();
  const errors: string[] = [];
  const routes: [RouteName, (c: number, n: number) => Promise<Res<unknown>>][] = [
    ["events", () => api<unknown>("GET", "/api/events")],
    ["event", () => api<unknown>("GET", `/api/events/${s.big.id}`)],
    ["order", (c, n) => api<unknown>("GET", `/api/orders/${s.orderIds[(c + n * CLIENTS) % PAID_ORDERS] ?? ""}`, { token: s.owner.token })],
    ["orgOrders", () => api<unknown>("GET", `/api/orgs/${s.orgId}/orders`, { token: s.owner.token })],
    ["attendees", () => api<unknown>("GET", `/api/orgs/${s.orgId}/events/${s.big.id}/attendees`, { token: s.owner.token })],
    ["ledger", () => api<unknown>("GET", `/api/orgs/${s.orgId}/ledger`, { token: s.owner.token })],
    ["create", (c) => {
      const b = s.buyers[c] as Account;
      return api<unknown>("POST", `/api/events/${s.buyEvent.id}/orders`, { token: b.token, idem: key(), body: { items: [{ ticket_type_id: s.buyTtId, quantity: 1 }] } });
    }],
  ];
  for (const [r] of routes) samples.set(r, []);
  const until = Date.now() + MEASURE_MS;
  await Promise.all(
    Array.from({ length: CLIENTS }, async (_, c) => {
      let n = c;
      while (Date.now() < until) {
        const [name, fn] = routes[n % routes.length] as [RouteName, (c: number, n: number) => Promise<Res<unknown>>];
        const res = await fn(c, n);
        const ok = name === "create" ? res.status === 201 : res.status === 200;
        if (!ok) errors.push(`${res.req} -> ${res.status} ${res.text.slice(0, 120)}`);
        samples.get(name)?.push(res.ms);
        n++;
      }
    }),
  );
  return { seed: s, samples, errors };
}

let run: Promise<Measured> | undefined;
const measured = (): Promise<Measured> => (run ??= measure());

function assertRoute(m: Measured, name: RouteName): void {
  const xs = m.samples.get(name) ?? [];
  assert.ok(xs.length >= 20, `${name}: only ${xs.length} samples`);
  const v = p95(xs);
  assert.ok(v < P95_MS, `${name}: p95 ${v.toFixed(0)} ms over ${xs.length} requests with ${CLIENTS} clients (limit ${P95_MS} ms)`);
}

describe("latency under 50 concurrent clients on the spec's dataset", { timeout: 900_000 }, () => {
  test("C-539 the seeded org has 100 events, 10,000 tickets and 5,000 ledger entries", async () => {
    const m = await measured();
    const s = m.seed;
    let events = 0;
    let cursor: string | null = null;
    do {
      const q: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      const page: Page<Event> = expectOk(await api<Page<Event>>("GET", `/api/orgs/${s.orgId}/events?limit=100${q}`, { token: s.owner.token }));
      events += page.items.length;
      cursor = page.next_cursor;
    } while (cursor);
    assert.equal(events, EVENTS);
    const l = await ledger(s.owner.token, s.orgId);
    assert.equal(l.summary.gross_cents, PAID_ORDERS * TICKETS_PER_ORDER * 1000);
    const detail = expectOk(await api<{ ticket_types: { remaining: number; quantity: number }[] }>("GET", `/api/events/${s.big.id}`));
    const tt = detail.ticket_types[0];
    assert.ok(tt);
    assert.equal(tt.quantity - tt.remaining, PAID_ORDERS * TICKETS_PER_ORDER);
  });

  test("C-537 C-538 C-547 50 concurrent clients on default-limit list routes get no errors", async () => {
    const m = await measured();
    assert.deepEqual(m.errors.slice(0, 10), [], `${m.errors.length} failed requests during the run`);
    const s = m.seed;
    for (const p of [`/api/orgs/${s.orgId}/orders`, `/api/orgs/${s.orgId}/events/${s.big.id}/attendees`, `/api/orgs/${s.orgId}/ledger`]) {
      const page = expectOk(await api<Page<unknown>>("GET", p, { token: s.owner.token }));
      assert.equal(page.items.length, 50, `${p} default limit`);
    }
  });

  test("C-535 C-540 public event list p95 under 500 ms", async () => {
    assertRoute(await measured(), "events");
  });

  test("C-535 C-541 public event detail p95 under 500 ms", async () => {
    assertRoute(await measured(), "event");
  });

  test("C-535 C-542 order detail p95 under 500 ms", async () => {
    assertRoute(await measured(), "order");
  });

  test("C-535 C-543 org order list p95 under 500 ms", async () => {
    assertRoute(await measured(), "orgOrders");
  });

  test("C-535 C-544 attendee list p95 under 500 ms", async () => {
    assertRoute(await measured(), "attendees");
  });

  test("C-535 C-545 ledger p95 under 500 ms", async () => {
    assertRoute(await measured(), "ledger");
  });

  test("C-536 C-546 order creation p95 under 500 ms", async () => {
    assertRoute(await measured(), "create");
  });
});
