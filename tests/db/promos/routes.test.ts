import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, addTeamMember, buildEvent, buildOrg, buildTeam, buildTicketType, buildUser, setEventTeam } from "../../../src/shared/builders.ts";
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

interface PromoJson {
  id: string;
  event_id: string;
  code: string;
  discount_type: string;
  discount_value: number;
  max_redemptions: number | null;
  ticket_type_ids: string[];
  starts_at: string | null;
  ends_at: string | null;
  active: boolean;
  redemptions: number;
  created_at: string;
}
interface Res {
  status: number;
  body: { promo_code: PromoJson; items: PromoJson[]; next_cursor: string | null; error: { code: string; message: string } };
}

async function call(method: "GET" | "POST" | "PATCH", url: string, token?: string, payload?: unknown): Promise<Res> {
  const res = await app.inject({
    method,
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, body: (res.body === "" ? null : JSON.parse(res.body)) as Res["body"] };
}

async function world() {
  const owner = await buildUser(db);
  const staff = await buildUser(db);
  const outsider = await buildUser(db);
  const org = await buildOrg(db, owner);
  await addMember(db, org.id, staff.id, "staff");
  const event = await buildEvent(db, org.id, { status: "draft" });
  const tt = await buildTicketType(db, event.id);
  const url = `/api/orgs/${org.id}/events/${event.id}/promo-codes`;
  return {
    org,
    event,
    tt,
    url,
    staffId: staff.id,
    owner: await issueToken(db, owner.id),
    staff: await issueToken(db, staff.id),
    outsider: await issueToken(db, outsider.id),
  };
}

const body = { code: "summer-25", discount_type: "percent", discount_value: 25 };

test("create returns 201 with the promo code, upper case, defaults filled in", async () => {
  const w = await world();
  const res = await call("POST", w.url, w.owner, body);
  assert.equal(res.status, 201);
  const p = res.body.promo_code;
  assert.equal(p.code, "SUMMER-25");
  assert.equal(p.event_id, w.event.id);
  assert.equal(p.discount_type, "percent");
  assert.equal(p.discount_value, 25);
  assert.equal(p.max_redemptions, null);
  assert.deepEqual(p.ticket_type_ids, []);
  assert.equal(p.starts_at, null);
  assert.equal(p.ends_at, null);
  assert.equal(p.active, true);
  assert.equal(p.redemptions, 0);
  assert.ok(p.id && !Number.isNaN(Date.parse(p.created_at)));
});

test("staff create too; every field round-trips", async () => {
  const w = await world();
  const res = await call("POST", w.url, w.staff, {
    code: "VIP1",
    discount_type: "amount",
    discount_value: 500,
    max_redemptions: 3,
    ticket_type_ids: [w.tt.id, w.tt.id],
    starts_at: "2027-01-01T00:00:00Z",
    ends_at: "2027-02-01T00:00:00.000Z",
    active: false,
  });
  assert.equal(res.status, 201);
  const p = res.body.promo_code;
  assert.deepEqual(
    { max: p.max_redemptions, types: p.ticket_type_ids, s: p.starts_at, e: p.ends_at, a: p.active },
    { max: 3, types: [w.tt.id], s: "2027-01-01T00:00:00.000Z", e: "2027-02-01T00:00:00.000Z", a: false },
  );
});

test("the code is unique in the event in any case, and free in another event", async () => {
  const w = await world();
  assert.equal((await call("POST", w.url, w.owner, body)).status, 201);
  const dup = await call("POST", w.url, w.owner, { ...body, code: "SUMMER-25", discount_type: "amount" });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, "promo_code_taken");
  const other = await buildEvent(db, w.org.id);
  assert.equal((await call("POST", `/api/orgs/${w.org.id}/events/${other.id}/promo-codes`, w.owner, body)).status, 201);
});

test("create validation: 400 for bad fields, another event's ticket type, unknown ids and a window that ends first", async () => {
  const w = await world();
  const other = await buildEvent(db, w.org.id);
  const otherTt = await buildTicketType(db, other.id);
  const bad: unknown[] = [
    {},
    { ...body, code: "abc" },
    { ...body, code: "has space" },
    { ...body, discount_type: "free" },
    { ...body, discount_value: 0 },
    { ...body, discount_value: 101 },
    { ...body, discount_type: "amount", discount_value: 0 },
    { ...body, max_redemptions: 0 },
    { ...body, ticket_type_ids: [otherTt.id] },
    { ...body, ticket_type_ids: [w.tt.id, "nope"] },
    { ...body, ticket_type_ids: ["bad\u0000id"] },
    { ...body, starts_at: "2027-01-02T00:00:00Z", ends_at: "2027-01-01T00:00:00Z" },
    { ...body, starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-01-01T00:00:00Z" },
    { ...body, ends_at: "yesterday" },
    { ...body, active: "yes" },
  ];
  for (const b of bad) {
    const res = await call("POST", w.url, w.owner, b);
    assert.equal(res.status, 400, JSON.stringify(b));
    assert.equal(res.body.error.code, "validation_error");
  }
  const none = await call("GET", w.url, w.owner);
  assert.equal(none.body.items.length, 0);
});

test("access: 401 without a token, 404 for a non-member, another org's event, an unknown event, or a team staff member's uncovered event", async () => {
  const w = await world();
  assert.equal((await call("POST", w.url, undefined, body)).status, 401);
  assert.equal((await call("GET", w.url)).status, 401);
  for (const method of ["POST", "GET"] as const) {
    assert.equal((await call(method, w.url, w.outsider, body)).status, 404);
    assert.equal((await call(method, `/api/orgs/${w.org.id}/events/nope/promo-codes`, w.owner, body)).status, 404);
  }
  const theirs = await world();
  assert.equal((await call("POST", `/api/orgs/${w.org.id}/events/${theirs.event.id}/promo-codes`, w.owner, body)).status, 404);
  const created = (await call("POST", w.url, w.owner, body)).body.promo_code;
  assert.equal((await call("PATCH", `${w.url}/${created.id}`, w.outsider, { active: false })).status, 404);

  const covered = await buildTeam(db, w.org.id, null, "Covered");
  const uncovered = await buildTeam(db, w.org.id, null, "Elsewhere");
  await addTeamMember(db, covered, w.staffId, "member");
  await setEventTeam(db, w.event.id, uncovered.id);
  for (const method of ["POST", "GET"] as const) assert.equal((await call(method, w.url, w.staff, { ...body, code: "TEAM" })).status, 404);
  assert.equal((await call("PATCH", `${w.url}/${created.id}`, w.staff, { active: false })).status, 404);
  await setEventTeam(db, w.event.id, covered.id);
  assert.equal((await call("POST", w.url, w.staff, { ...body, code: "TEAM" })).status, 201);
  assert.equal((await call("GET", w.url, w.staff)).body.items.length, 2);
  assert.equal((await call("PATCH", `${w.url}/${created.id}`, w.staff, { active: false })).status, 200);
});

test("list is paginated, oldest first, and holds only this event's codes", async () => {
  const w = await world();
  const codes = ["AAAA", "BBBB", "CCCC"];
  for (const code of codes) await call("POST", w.url, w.owner, { ...body, code });
  const other = await buildEvent(db, w.org.id);
  await call("POST", `/api/orgs/${w.org.id}/events/${other.id}/promo-codes`, w.owner, { ...body, code: "DDDD" });
  const first = await call("GET", `${w.url}?limit=2`, w.owner);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.items.map((p) => p.code), ["AAAA", "BBBB"]);
  assert.ok(first.body.next_cursor);
  const second = await call("GET", `${w.url}?limit=2&cursor=${encodeURIComponent(first.body.next_cursor ?? "")}`, w.owner);
  assert.deepEqual(second.body.items.map((p) => p.code), ["CCCC"]);
  assert.equal(second.body.next_cursor, null);
  const otherList = await call("GET", `/api/orgs/${w.org.id}/events/${other.id}/promo-codes?cursor=${encodeURIComponent(first.body.next_cursor ?? "")}`, w.owner);
  assert.equal(otherList.status, 400);
  assert.equal((await call("GET", `${w.url}?limit=0`, w.owner)).status, 400);
});

test("PATCH changes max_redemptions, ends_at and active, and nothing else", async () => {
  const w = await world();
  const p = (await call("POST", w.url, w.owner, { ...body, starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-06-01T00:00:00Z", max_redemptions: 4 })).body.promo_code;
  const url = `${w.url}/${p.id}`;
  const res = await call("PATCH", url, w.owner, { max_redemptions: 10, active: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.promo_code.max_redemptions, 10);
  assert.equal(res.body.promo_code.active, false);
  assert.equal(res.body.promo_code.ends_at, "2027-06-01T00:00:00.000Z");
  const cleared = await call("PATCH", url, w.owner, { ends_at: null, max_redemptions: null });
  assert.equal(cleared.body.promo_code.ends_at, null);
  assert.equal(cleared.body.promo_code.max_redemptions, null);
  assert.equal(cleared.body.promo_code.active, false);
  assert.equal(cleared.body.promo_code.starts_at, "2027-01-01T00:00:00.000Z");
  for (const b of [{}, { code: "OTHER" }, { discount_type: "amount" }, { discount_value: 5 }, { ticket_type_ids: [] }, { starts_at: null }, { active: true, code: "X" }, { max_redemptions: 0 }, { ends_at: "2026-12-31T00:00:00Z" }, { ends_at: "2027-01-01T00:00:00Z" }, [1]]) {
    const bad = await call("PATCH", url, w.owner, b);
    assert.equal(bad.status, 400, JSON.stringify(b));
  }
  assert.equal((await call("PATCH", url, w.owner)).status, 400);
  const after = (await call("GET", w.url, w.owner)).body.items[0];
  assert.deepEqual(after, cleared.body.promo_code);
});

test("PATCH of a promo of another event, or an unknown one, is 404 before the body is checked", async () => {
  const w = await world();
  const other = await buildEvent(db, w.org.id);
  const theirs = (await call("POST", `/api/orgs/${w.org.id}/events/${other.id}/promo-codes`, w.owner, body)).body.promo_code;
  assert.equal((await call("PATCH", `${w.url}/${theirs.id}`, w.owner, { active: false })).status, 404);
  assert.equal((await call("PATCH", `${w.url}/${theirs.id}`, w.owner, { code: "X" })).status, 404);
  assert.equal((await call("PATCH", `${w.url}/unknown`, w.owner, { active: false })).status, 404);
  assert.equal((await call("PATCH", `${w.url}/bad%00id`, w.owner, { active: false })).status, 404);
});

test("max_redemptions may drop to the redemptions in use but not below: 409 max_redemptions_below_used", async () => {
  const w = await world();
  const p = (await call("POST", w.url, w.owner, { ...body, max_redemptions: 10 })).body.promo_code;
  await db.query("UPDATE promo_codes SET redeemed = 3 WHERE id = $1", [p.id]);
  const below = await call("PATCH", `${w.url}/${p.id}`, w.owner, { max_redemptions: 2 });
  assert.equal(below.status, 409);
  assert.equal(below.body.error.code, "max_redemptions_below_used");
  const equal = await call("PATCH", `${w.url}/${p.id}`, w.owner, { max_redemptions: 3 });
  assert.equal(equal.status, 200);
  assert.equal(equal.body.promo_code.redemptions, 3);
});

test("a cancelled event refuses create and PATCH with 409 event_cancelled after the 400 checks; the list still reads", async () => {
  const w = await world();
  const p = (await call("POST", w.url, w.owner, body)).body.promo_code;
  await db.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [w.event.id]);
  const create = await call("POST", w.url, w.owner, { ...body, code: "LATE" });
  assert.equal(create.status, 409);
  assert.equal(create.body.error.code, "event_cancelled");
  assert.equal((await call("POST", w.url, w.owner, { ...body, code: "x" })).status, 400);
  const patch = await call("PATCH", `${w.url}/${p.id}`, w.owner, { active: false });
  assert.equal(patch.body.error.code, "event_cancelled");
  assert.equal((await call("PATCH", `${w.url}/${p.id}`, w.owner, { code: "X" })).status, 400);
  assert.equal((await call("GET", w.url, w.owner)).body.items.length, 1);
});

test("there is no delete route", async () => {
  const w = await world();
  const p = (await call("POST", w.url, w.owner, body)).body.promo_code;
  const res = await app.inject({ method: "DELETE", url: `${w.url}/${p.id}`, headers: { authorization: `Bearer ${w.owner}` } });
  assert.ok(res.statusCode === 404 || res.statusCode === 405, String(res.statusCode));
  assert.equal((await call("GET", w.url, w.owner)).body.items.length, 1);
});

test("concurrent creates of one code in one event: exactly one 201, the rest 409 promo_code_taken", async () => {
  const w = await world();
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => call("POST", w.url, w.owner, { ...body, code: i % 2 ? "race" : "RACE" })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  for (const r of results.filter((r) => r.status !== 201)) assert.equal(r.body.error.code, "promo_code_taken");
});
