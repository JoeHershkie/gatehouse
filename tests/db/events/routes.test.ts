import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one } from "../../../src/shared/db.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
const config = { ...loadConfig(), logLevel: "silent" };
let app: FastifyInstance;

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, await loadModules());
});
after(async () => {
  await app.close();
  await db.end();
});

type Json = Record<string, unknown>;
interface EventJson {
  id: string;
  status: string;
  starts_at: string;
  ends_at: string;
  starts_at_local: string;
  ends_at_local: string;
  timezone: string;
  title: string;
  description: string;
  updated_at: string;
  cover_url: string | null;
}
interface TicketTypeJson {
  id: string;
  quantity: number;
  remaining: number;
  max_per_order: number;
  sales_start: string | null;
  sales_end: string | null;
  name: string;
  price_cents: number;
}

async function call(method: "GET" | "POST" | "PATCH", url: string, token?: string, payload?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(payload === undefined ? {} : { payload: payload as Json }),
  });
  const body: unknown = res.body === "" ? null : JSON.parse(res.body);
  return { status: res.statusCode, body: body as Json & { error?: { code: string } } };
}

async function setup() {
  const owner = await buildUser(db);
  const staff = await buildUser(db);
  const outsider = await buildUser(db);
  const org = await buildOrg(db, owner);
  await addMember(db, org.id, staff.id, "staff");
  return {
    org,
    owner: await issueToken(db, owner.id),
    staff: await issueToken(db, staff.id),
    outsider: await issueToken(db, outsider.id),
  };
}

const eventBody = {
  title: "Launch",
  description: "Doors at 7",
  timezone: "America/Toronto",
  starts_at_local: "2027-03-13T19:00",
  ends_at_local: "2027-03-13T22:00",
};

async function createEvent(orgId: string, token: string, body: Json = eventBody): Promise<EventJson> {
  const res = await call("POST", `/api/orgs/${orgId}/events`, token, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.event as EventJson;
}

async function addTicketType(orgId: string, eventId: string, token: string, body: Json = { name: "GA", price_cents: 2500, quantity: 10 }) {
  const res = await call("POST", `/api/orgs/${orgId}/events/${eventId}/ticket-types`, token, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.ticket_type as TicketTypeJson;
}

test("owner and staff create draft events with local and UTC times; outsiders get 404, no token 401", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  assert.equal(ev.status, "draft");
  assert.equal(ev.starts_at, "2027-03-14T00:00:00.000Z");
  assert.equal(ev.ends_at, "2027-03-14T03:00:00.000Z");
  assert.equal(ev.starts_at_local, "2027-03-13T19:00");
  assert.equal(ev.cover_url, null);
  assert.deepEqual(Object.keys(ev).sort(), [
    "cover_url", "created_at", "description", "ends_at", "ends_at_local", "id", "org_id", "starts_at", "starts_at_local", "status",
    "tax_rate_bps", "team_id", "timezone", "title", "updated_at",
  ]);
  await createEvent(s.org.id, s.staff);
  assert.equal((await call("POST", `/api/orgs/${s.org.id}/events`, s.outsider, eventBody)).status, 404);
  assert.equal((await call("POST", `/api/orgs/${s.org.id}/events`, undefined, eventBody)).status, 401);
  assert.equal((await call("POST", `/api/orgs/nope/events`, s.owner, eventBody)).status, 404);
});

test("create validates after membership: outsiders with a bad body still get 404", async () => {
  const s = await setup();
  assert.equal((await call("POST", `/api/orgs/${s.org.id}/events`, s.outsider, { title: 5 })).status, 404);
  const bad = await call("POST", `/api/orgs/${s.org.id}/events`, s.owner, { ...eventBody, timezone: "Mars/Olympus" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error?.code, "validation_error");
  const gap = await call("POST", `/api/orgs/${s.org.id}/events`, s.owner, { ...eventBody, starts_at_local: "2027-03-14T02:30", ends_at_local: "2027-03-14T05:00" });
  assert.equal(gap.status, 400);
  assert.equal(gap.body.error?.code, "invalid_local_time");
  const backwards = await call("POST", `/api/orgs/${s.org.id}/events`, s.owner, { ...eventBody, ends_at_local: "2027-03-13T18:00" });
  assert.equal(backwards.status, 400);
  assert.equal(backwards.body.error?.code, "validation_error");
  const notJson = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events`,
    headers: { authorization: `Bearer ${s.owner}`, "content-type": "application/json" },
    payload: "{nope",
  });
  assert.equal(notJson.statusCode, 400);
});

test("a fall-back local time resolves to the earlier instant through the API", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner, { ...eventBody, starts_at_local: "2027-11-07T01:30", ends_at_local: "2027-11-07T03:00" });
  assert.equal(ev.starts_at, "2027-11-07T05:30:00.000Z");
});

test("members list and read org events in every status; outsiders get 404", async () => {
  const s = await setup();
  const draft = await createEvent(s.org.id, s.owner);
  const published = await buildEvent(db, s.org.id, { status: "published" });
  const cancelled = await buildEvent(db, s.org.id, { status: "cancelled" });
  const list = await call("GET", `/api/orgs/${s.org.id}/events`, s.staff);
  assert.equal(list.status, 200);
  assert.deepEqual((list.body.items as EventJson[]).map((e) => e.id), [draft.id, published.id, cancelled.id]);
  assert.equal(list.body.next_cursor, null);
  const detail = await call("GET", `/api/orgs/${s.org.id}/events/${draft.id}`, s.staff);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.ticket_types, []);
  assert.equal((detail.body.event as EventJson).id, draft.id);
  assert.equal((await call("GET", `/api/orgs/${s.org.id}/events/${cancelled.id}`, s.owner)).status, 200);
  assert.equal((await call("GET", `/api/orgs/${s.org.id}/events`, s.outsider)).status, 404);
  assert.equal((await call("GET", `/api/orgs/${s.org.id}/events/${draft.id}`, s.outsider)).status, 404);
  const other = await setup();
  assert.equal((await call("GET", `/api/orgs/${other.org.id}/events/${draft.id}`, other.owner)).status, 404);
});

test("the org event list paginates oldest first with a cursor bound to that list", async () => {
  const s = await setup();
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push((await buildEvent(db, s.org.id, { status: "draft" })).id);
  const first = await call("GET", `/api/orgs/${s.org.id}/events?limit=2`, s.owner);
  assert.deepEqual((first.body.items as EventJson[]).map((e) => e.id), ids.slice(0, 2));
  const cursor = first.body.next_cursor as string;
  const second = await call("GET", `/api/orgs/${s.org.id}/events?limit=2&cursor=${encodeURIComponent(cursor)}`, s.owner);
  assert.deepEqual((second.body.items as EventJson[]).map((e) => e.id), ids.slice(2, 4));
  const third = await call("GET", `/api/orgs/${s.org.id}/events?limit=2&cursor=${encodeURIComponent(second.body.next_cursor as string)}`, s.owner);
  assert.deepEqual((third.body.items as EventJson[]).map((e) => e.id), ids.slice(4));
  assert.equal(third.body.next_cursor, null);
  assert.equal((await call("GET", `/api/orgs/${s.org.id}/events?limit=0`, s.owner)).status, 400);
  assert.equal((await call("GET", `/api/orgs/${s.org.id}/events?cursor=forged`, s.owner)).status, 400);
  assert.equal((await call("GET", `/api/events?cursor=${encodeURIComponent(cursor)}`)).status, 400);
});

test("PATCH changes only the fields sent and recomputes UTC when the zone or a local time changes", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  const renamed = await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}`, s.staff, { title: "Renamed" });
  assert.equal(renamed.status, 200);
  const r = renamed.body.event as EventJson;
  assert.equal(r.title, "Renamed");
  assert.equal(r.description, ev.description);
  assert.equal(r.starts_at, ev.starts_at);
  const moved = (await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}`, s.owner, { timezone: "Europe/London" })).body.event as EventJson;
  assert.equal(moved.timezone, "Europe/London");
  assert.equal(moved.starts_at_local, "2027-03-13T19:00");
  assert.equal(moved.starts_at, "2027-03-13T19:00:00.000Z");
  const later = (await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}`, s.owner, { ends_at_local: "2027-03-14T01:00" })).body.event as EventJson;
  assert.equal(later.ends_at, "2027-03-14T01:00:00.000Z");
  assert.equal(later.starts_at, "2027-03-13T19:00:00.000Z");
  const tooLate = await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}`, s.owner, { starts_at_local: "2027-03-14T02:00" });
  assert.equal(tooLate.status, 400);
  const gap = await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}`, s.owner, { timezone: "Europe/London", starts_at_local: "2027-03-28T01:30", ends_at_local: "2027-03-28T05:00" });
  assert.equal(gap.body.error?.code, "invalid_local_time");
  assert.equal((await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}`, s.owner, { title: null })).status, 400);
  assert.equal((await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}`, s.outsider, { title: "x" })).status, 404);
  const unchanged = (await call("GET", `/api/orgs/${s.org.id}/events/${ev.id}`, s.owner)).body.event as EventJson;
  assert.equal(unchanged.ends_at, "2027-03-14T01:00:00.000Z");
});

test("publish needs a ticket type, is idempotent, and makes the event public", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  const early = await call("POST", `/api/orgs/${s.org.id}/events/${ev.id}/publish`, s.staff);
  assert.equal(early.status, 409);
  assert.equal(early.body.error?.code, "no_ticket_types");
  assert.equal((await call("GET", `/api/events/${ev.id}`)).status, 404);
  const tt = await addTicketType(s.org.id, ev.id, s.staff);
  const pub = await call("POST", `/api/orgs/${s.org.id}/events/${ev.id}/publish`, s.staff);
  assert.equal(pub.status, 200);
  const p = pub.body.event as EventJson;
  assert.equal(p.status, "published");
  const again = await call("POST", `/api/orgs/${s.org.id}/events/${ev.id}/publish`, s.owner);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.event, p);
  const pubDetail = await call("GET", `/api/events/${ev.id}`, "not-a-real-token");
  assert.equal(pubDetail.status, 200);
  assert.deepEqual(pubDetail.body.event, p);
  assert.deepEqual((pubDetail.body.ticket_types as TicketTypeJson[]).map((t) => t.id), [tt.id]);
  assert.equal((await call("POST", `/api/orgs/${s.org.id}/events/${ev.id}/publish`, s.outsider)).status, 404);
});

test("ticket types: defaults, remaining, validation and PATCH of only the fields sent", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  const tt = await addTicketType(s.org.id, ev.id, s.owner, { name: "GA", price_cents: 0, quantity: 5, sales_end: "2027-03-13T10:00:00-05:00" });
  assert.equal(tt.max_per_order, 10);
  assert.equal(tt.remaining, 5);
  assert.equal(tt.sales_start, null);
  assert.equal(tt.sales_end, "2027-03-13T15:00:00.000Z");
  const url = `/api/orgs/${s.org.id}/events/${ev.id}/ticket-types`;
  const bad = await call("POST", url, s.owner, { name: "GA", price_cents: -1, quantity: 5 });
  assert.equal(bad.status, 400);
  assert.equal((await call("POST", url, s.owner, { name: "GA", price_cents: 1, quantity: 5, sales_start: "2027-02-02T00:00:00Z", sales_end: "2027-02-01T00:00:00Z" })).status, 400);
  assert.equal((await call("POST", url, s.outsider, { name: "GA", price_cents: 1, quantity: 5 })).status, 404);
  const patched = await call("PATCH", `${url}/${tt.id}`, s.staff, { price_cents: 1500, sales_end: null });
  assert.equal(patched.status, 200);
  const p = patched.body.ticket_type as TicketTypeJson;
  assert.equal(p.price_cents, 1500);
  assert.equal(p.sales_end, null);
  assert.equal(p.name, "GA");
  assert.equal(p.quantity, 5);
  const other = await createEvent(s.org.id, s.owner);
  assert.equal((await call("PATCH", `/api/orgs/${s.org.id}/events/${other.id}/ticket-types/${tt.id}`, s.owner, { quantity: 3 })).status, 404);
  assert.equal((await call("PATCH", `${url}/${tt.id}`, s.outsider, { quantity: 3 })).status, 404);
  assert.equal((await call("PATCH", `${url}/nope`, s.owner, { quantity: 3 })).status, 404);
});

test("lowering quantity below sold plus held is 409 quantity_below_sold and leaves the counters alone", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  const tt = await addTicketType(s.org.id, ev.id, s.owner, { name: "GA", price_cents: 100, quantity: 10 });
  await db.query("UPDATE ticket_types SET reserved = 3, issued = 4 WHERE id = $1", [tt.id]);
  const url = `/api/orgs/${s.org.id}/events/${ev.id}/ticket-types/${tt.id}`;
  const refused = await call("PATCH", url, s.owner, { quantity: 6 });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error?.code, "quantity_below_sold");
  const ok = await call("PATCH", url, s.owner, { quantity: 7 });
  assert.equal(ok.status, 200);
  assert.equal((ok.body.ticket_type as TicketTypeJson).remaining, 0);
  const counters = await one<{ reserved: number; issued: number }>(db, "SELECT reserved, issued FROM ticket_types WHERE id = $1", [tt.id]);
  assert.deepEqual(counters, { reserved: 3, issued: 4 });
  const bad = await call("PATCH", url, s.owner, { quantity: 0 });
  assert.equal(bad.status, 400);
});

test("a cancelled event refuses edits, publish and ticket type changes with 409 after the 404 and 400 checks", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  const tt = await addTicketType(s.org.id, ev.id, s.owner);
  await db.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [ev.id]);
  const base = `/api/orgs/${s.org.id}/events/${ev.id}`;
  const attempts = [
    await call("PATCH", base, s.owner, { title: "x" }),
    await call("POST", `${base}/publish`, s.owner),
    await call("POST", `${base}/ticket-types`, s.owner, { name: "VIP", price_cents: 1, quantity: 1 }),
    await call("PATCH", `${base}/ticket-types/${tt.id}`, s.owner, { quantity: 5 }),
  ];
  for (const res of attempts) {
    assert.equal(res.status, 409);
    assert.equal(res.body.error?.code, "event_cancelled");
  }
  assert.equal((await call("PATCH", base, s.owner, { title: "" })).status, 400);
  assert.equal((await call("POST", `${base}/ticket-types`, s.owner, { name: "VIP" })).status, 400);
  assert.equal((await call("PATCH", base, s.outsider, { title: "x" })).status, 404);
  assert.equal((await call("GET", `/api/events/${ev.id}`)).status, 404);
});

test("the public list shows published events only, filters by org slug, and an unknown slug is empty", async () => {
  const a = await setup();
  const b = await setup();
  const pubA = await buildEvent(db, a.org.id, { status: "published" });
  await buildEvent(db, a.org.id, { status: "draft" });
  await buildEvent(db, a.org.id, { status: "cancelled" });
  const pubB = await buildEvent(db, b.org.id, { status: "published" });
  await buildTicketType(db, pubA.id);
  const onlyA = await call("GET", `/api/events?org=${a.org.slug}`);
  assert.equal(onlyA.status, 200);
  assert.deepEqual((onlyA.body.items as EventJson[]).map((e) => e.id), [pubA.id]);
  const all = await call("GET", "/api/events?limit=100");
  const ids = (all.body.items as EventJson[]).map((e) => e.id);
  assert.ok(ids.includes(pubA.id) && ids.includes(pubB.id));
  assert.ok((all.body.items as EventJson[]).every((e) => e.status === "published"));
  assert.deepEqual(await call("GET", "/api/events?org=no-such-org"), { status: 200, body: { items: [], next_cursor: null } });
  assert.equal((await call("GET", "/api/events?limit=abc")).status, 400);
  assert.equal((await call("GET", `/api/events?org=${a.org.slug}&org=${b.org.slug}`)).status, 400);
  assert.equal((await call("GET", "/api/events", "garbage-token")).status, 200);
});

test("the public event list pages through every published event without repeats", async () => {
  const s = await setup();
  const mine: string[] = [];
  for (let i = 0; i < 7; i++) mine.push((await buildEvent(db, s.org.id, { status: "published" })).id);
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const q: string = `/api/events?org=${s.org.slug}&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = await call("GET", q);
    assert.equal(page.status, 200);
    seen.push(...(page.body.items as EventJson[]).map((e) => e.id));
    cursor = page.body.next_cursor as string | null;
  } while (cursor);
  assert.deepEqual(seen, mine);
});

test("the OpenAPI document describes the event routes", async () => {
  const res = await app.inject({ method: "GET", url: "/openapi.json" });
  const paths = Object.keys(res.json<{ paths: Json }>().paths);
  for (const p of ["/api/orgs/{orgId}/events", "/api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}", "/api/events", "/api/events/{eventId}"]) {
    assert.ok(paths.includes(p), p);
  }
});

test("ids and slugs no row can match (a NUL byte) are unknown, not invalid input", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  const nul = "%00";
  assert.equal((await call("GET", `/api/events/${nul}`)).status, 404);
  assert.equal((await call("GET", `/api/orgs/${nul}/events`, s.owner)).status, 404);
  assert.equal((await call("GET", `/api/orgs/${s.org.id}/events/a${nul}`, s.owner)).status, 404);
  assert.equal((await call("PATCH", `/api/orgs/${s.org.id}/events/${ev.id}/ticket-types/${nul}`, s.owner, { quantity: 1 })).status, 404);
  assert.deepEqual(await call("GET", `/api/events?org=${nul}`), { status: 200, body: { items: [], next_cursor: null } });
});

test("a PATCH whose JSON body is empty or not an object is 400 validation_error", async () => {
  const s = await setup();
  const ev = await createEvent(s.org.id, s.owner);
  const tt = await addTicketType(s.org.id, ev.id, s.owner);
  for (const url of [`/api/orgs/${s.org.id}/events/${ev.id}`, `/api/orgs/${s.org.id}/events/${ev.id}/ticket-types/${tt.id}`]) {
    for (const raw of ["", "[]", "null", "42", '"text"', "true"]) {
      const res = await app.inject({
        method: "PATCH",
        url,
        headers: { authorization: `Bearer ${s.owner}`, "content-type": "application/json" },
        payload: raw,
      });
      assert.equal(res.statusCode, 400, `${url} ${JSON.stringify(raw)}`);
      assert.equal(res.json<{ error: { code: string } }>().error.code, "validation_error");
    }
  }
});
