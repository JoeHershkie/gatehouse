import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { createEvent, createTicketType, eventBody, key, order, register, slug, ticketTypeBody, world } from "../lib/fixtures.ts";
import type { Event, Order, OrderBody, TicketType, User, World } from "../lib/fixtures.ts";
import { stillHealthy } from "../lib/routes.ts";

interface Target {
  method: string;
  path: string;
  token?: string | undefined;
  idem?: boolean;
}

async function targets(w: World): Promise<Target[]> {
  const pending = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
  const o = w.org.id;
  const e = w.event.id;
  return [
    { method: "POST", path: "/api/auth/register" },
    { method: "POST", path: "/api/auth/login" },
    { method: "POST", path: "/api/orgs", token: w.owner.token },
    { method: "POST", path: `/api/orgs/${o}/members`, token: w.owner.token },
    { method: "PATCH", path: `/api/orgs/${o}/members/${w.staff.user.id}`, token: w.owner.token },
    { method: "POST", path: `/api/orgs/${o}/events`, token: w.owner.token },
    { method: "PATCH", path: `/api/orgs/${o}/events/${e}`, token: w.owner.token },
    { method: "POST", path: `/api/orgs/${o}/events/${e}/ticket-types`, token: w.owner.token },
    { method: "PATCH", path: `/api/orgs/${o}/events/${e}/ticket-types/${w.tt.id}`, token: w.owner.token },
    { method: "POST", path: `/api/events/${e}/orders`, token: w.buyer.token, idem: true },
    { method: "POST", path: `/api/orders/${pending.order.id}/pay`, token: w.buyer.token },
    { method: "POST", path: `/api/orgs/${o}/orders/${pending.order.id}/refunds`, token: w.owner.token, idem: true },
    { method: "POST", path: `/api/orgs/${o}/events/${e}/check-in`, token: w.staff.token },
    { method: "POST", path: `/api/orgs/${o}/webhooks`, token: w.owner.token },
  ];
}

function send(t: Target, raw: string, contentType = "application/json"): Promise<Res<unknown>> {
  return api<unknown>(t.method, t.path, { token: t.token, raw, headers: { "content-type": contentType }, idem: t.idem ? key() : undefined });
}

describe("malformed input", () => {
  test("C-555 C-038 malformed JSON on every JSON body route is 400 validation_error", async () => {
    const w = await world();
    for (const t of await targets(w)) {
      for (const raw of ['{"email": ', "{'a':1}", "not json", '{"a":1}}', "\u0000"]) {
        expectError(await send(t, raw), 400, "validation_error");
      }
    }
    await stillHealthy(w.owner.token);
  });

  test("C-555 a JSON body that is an array, null, number, string or empty is 400 validation_error", async () => {
    const w = await world();
    for (const t of await targets(w)) {
      for (const raw of ["[]", "null", "42", '"text"', "true", ""]) {
        if (raw === "" && t.method === "PATCH") continue;
        expectError(await send(t, raw), 400, "validation_error");
      }
    }
    await stillHealthy(w.owner.token);
  });

  test("C-555 C-019 a non-JSON content type on a JSON route is 400 validation_error", async () => {
    const w = await world();
    for (const t of await targets(w)) {
      for (const ct of ["text/plain", "application/x-www-form-urlencoded"]) {
        expectError(await send(t, "email=a&password=b", ct), 400, "validation_error");
      }
    }
    await stillHealthy(w.owner.token);
  });

  test("C-556 wrong types in each field are 400 validation_error and numbers are never coerced from strings", async () => {
    const w = await world();
    const pending = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const o = w.org.id;
    const e = w.event.id;
    const cases: [string, string, string | undefined, unknown, boolean?][] = [
      ["POST", "/api/auth/register", undefined, { email: 5, password: "long-enough-pw", name: "x" }],
      ["POST", "/api/auth/register", undefined, { email: `t-${key()}@example.com`, password: 1234567890123, name: "x" }],
      ["POST", "/api/auth/register", undefined, { email: `t-${key()}@example.com`, password: "long-enough-pw", name: { a: 1 } }],
      ["POST", "/api/auth/register", undefined, { email: [`t-${key()}@example.com`], password: "long-enough-pw", name: "x" }],
      ["POST", "/api/auth/login", undefined, { email: w.buyer.email, password: ["x"] }],
      ["POST", "/api/orgs", w.owner.token, { name: ["x"], slug: slug() }],
      ["POST", "/api/orgs", w.owner.token, { name: "x", slug: 12345 }],
      ["POST", `/api/orgs/${o}/members`, w.owner.token, { email: w.buyer.email, role: 1 }],
      ["PATCH", `/api/orgs/${o}/members/${w.staff.user.id}`, w.owner.token, { role: null }],
      ["POST", `/api/orgs/${o}/events`, w.owner.token, eventBody({ title: 7 })],
      ["POST", `/api/orgs/${o}/events`, w.owner.token, eventBody({ starts_at_local: 1_900_000_000 })],
      ["POST", `/api/orgs/${o}/events`, w.owner.token, eventBody({ timezone: null })],
      ["PATCH", `/api/orgs/${o}/events/${e}`, w.owner.token, { title: false }],
      ["POST", `/api/orgs/${o}/events/${e}/ticket-types`, w.owner.token, ticketTypeBody({ price_cents: "100" })],
      ["POST", `/api/orgs/${o}/events/${e}/ticket-types`, w.owner.token, ticketTypeBody({ quantity: "5" })],
      ["POST", `/api/orgs/${o}/events/${e}/ticket-types`, w.owner.token, ticketTypeBody({ max_per_order: "2" })],
      ["POST", `/api/orgs/${o}/events/${e}/ticket-types`, w.owner.token, ticketTypeBody({ price_cents: true })],
      ["POST", `/api/orgs/${o}/events/${e}/ticket-types`, w.owner.token, ticketTypeBody({ sales_start: 12 })],
      ["PATCH", `/api/orgs/${o}/events/${e}/ticket-types/${w.tt.id}`, w.owner.token, { quantity: "50" }],
      ["POST", `/api/events/${e}/orders`, w.buyer.token, { items: "all" }, true],
      ["POST", `/api/events/${e}/orders`, w.buyer.token, { items: [{ ticket_type_id: w.tt.id, quantity: "1" }] }, true],
      ["POST", `/api/events/${e}/orders`, w.buyer.token, { items: [{ ticket_type_id: 5, quantity: 1 }] }, true],
      ["POST", `/api/events/${e}/orders`, w.buyer.token, { items: [{ ticket_type_id: w.tt.id, quantity: 1.5 }] }, true],
      ["POST", `/api/events/${e}/orders`, w.buyer.token, { items: [null] }, true],
      ["POST", `/api/orgs/${o}/orders/${pending.order.id}/refunds`, w.owner.token, { ticket_ids: "x" }, true],
      ["POST", `/api/orgs/${o}/events/${e}/check-in`, w.staff.token, { code: 12345 }],
      ["POST", `/api/orgs/${o}/webhooks`, w.owner.token, { url: 5, events: ["order.paid"] }],
      ["POST", `/api/orgs/${o}/webhooks`, w.owner.token, { url: "https://example.com/h", events: "order.paid" }],
    ];
    for (const [method, path, token, body, idem] of cases) {
      expectError(await api(method, path, { token, body, idem: idem ? key() : undefined }), 400, "validation_error");
    }
    const card = await api("POST", `/api/orders/${pending.order.id}/pay`, { token: w.buyer.token, body: { card_number: 4242424242424242 } });
    expectError(card, 400);
    const still = expectOk(await api<OrderBody>("GET", `/api/orders/${pending.order.id}`, { token: w.buyer.token }));
    assert.equal(still.order.status, "pending", "a numeric card number must not pay");
  });

  test("C-556 malformed list query parameters are 4xx, never 5xx", async () => {
    const a = await register();
    for (const q of ["limit=abc", "limit=1.5", "limit=99999999999999999999999", "limit=", "cursor=%00", `cursor=${"z".repeat(5000)}`, "limit=1&limit=2"]) {
      const res = await api("GET", `/api/orgs?${q}`, { token: a.token });
      assert.ok(res.status < 500, `${res.req}: ${res.status}`);
      if (res.status >= 400) expectError(res, res.status);
    }
  });

  test("C-557 huge strings are 400 or stored, never 5xx", async () => {
    const w = await world();
    const huge = "x".repeat(100_000);
    const uni = "é中😀".repeat(25_000);
    const name = await api<{ user: User }>("POST", "/api/auth/register", { body: { email: `h-${key()}@example.com`, password: "long-enough-pw", name: huge } });
    assert.ok(name.status === 201 || name.status === 400, `${name.req}: ${name.status}`);
    if (name.status === 400) expectError(name, 400, "validation_error");
    expectError(await api("POST", "/api/auth/register", { body: { email: `h-${key()}@example.com`, password: huge, name: "x" } }), 400, "validation_error");
    expectError(await api("POST", "/api/auth/register", { body: { email: `${huge}@example.com`, password: "long-enough-pw", name: "x" } }), 400, "validation_error");
    const login = await api("POST", "/api/auth/login", { body: { email: w.buyer.email, password: huge } });
    assert.ok(login.status === 400 || login.status === 401, `${login.req}: ${login.status}`);
    expectError(login, login.status);
    expectError(await api("POST", "/api/orgs", { token: w.owner.token, body: { name: "x", slug: huge } }), 400, "validation_error");
    for (const body of [eventBody({ title: huge }), eventBody({ description: uni }), eventBody({ timezone: huge })]) {
      const r = await api<{ event: Event }>("POST", `/api/orgs/${w.org.id}/events`, { token: w.owner.token, body });
      assert.ok(r.status === 201 || r.status === 400, `${r.req}: ${r.status}`);
    }
    const tt = await api<{ ticket_type: TicketType }>("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types`, { token: w.owner.token, body: ticketTypeBody({ name: uni }) });
    assert.ok(tt.status === 201 || tt.status === 400, `${tt.req}: ${tt.status}`);
    const scan = await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, { token: w.staff.token, body: { code: huge } });
    assert.ok(scan.status === 400 || scan.status === 404, `${scan.req}: ${scan.status}`);
    expectError(scan, scan.status);
    const pending = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await api("POST", `/api/orders/${pending.order.id}/pay`, { token: w.buyer.token, body: { card_number: huge } }), 400, "invalid_card");
    await stillHealthy(w.owner.token);
  });

  test("C-557 numbers far outside every range are 400, never 5xx", async () => {
    const w = await world();
    for (const v of [1e300, -1e300, 2 ** 63, Number.MAX_SAFE_INTEGER + 2]) {
      for (const f of ["price_cents", "quantity", "max_per_order"]) {
        expectError(
          await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types`, { token: w.owner.token, body: ticketTypeBody({ [f]: v }) }),
          400,
          "validation_error",
        );
      }
      const r = await api("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: w.tt.id, quantity: v }] } });
      assert.equal(r.status, 400, `${r.req}: ${r.status} ${r.text.slice(0, 200)}`);
    }
  });

  test("C-558 unexpected fields are ignored and never escalate privileges", async () => {
    const other = await world();
    const reg = await api<{ user: User & Record<string, unknown>; token: string }>("POST", "/api/auth/register", {
      body: { email: `x-${key()}@example.com`, password: "long-enough-pw", name: "Extra", id: "fixed-id", is_admin: true, role: "owner", password_hash: "x" },
    });
    expectOk(reg, 201);
    assert.notEqual(reg.body.user.id, "fixed-id");
    assert.equal(reg.body.user.is_admin, undefined);
    const token = reg.body.token;
    const org = expectOk(await api<{ org: { id: string } }>("POST", "/api/orgs", { token, body: { name: "x", slug: slug(), id: other.org.id, owner_id: other.owner.user.id } }), 201);
    assert.notEqual(org.org.id, other.org.id);
    const ev = expectOk(
      await api<{ event: Event }>("POST", `/api/orgs/${org.org.id}/events`, { token, body: eventBody({ status: "published", org_id: other.org.id, id: other.event.id, cover_url: "http://evil/x.png" }) }),
      201,
    );
    assert.equal(ev.event.status, "draft");
    assert.equal(ev.event.org_id, org.org.id);
    assert.notEqual(ev.event.id, other.event.id);
    assert.equal(ev.event.cover_url, null);
    const tt = expectOk(
      await api<{ ticket_type: TicketType }>("POST", `/api/orgs/${org.org.id}/events/${ev.event.id}/ticket-types`, {
        token,
        body: ticketTypeBody({ quantity: 10, remaining: 0, event_id: other.event.id, sold: 99 }),
      }),
      201,
    );
    assert.equal(tt.ticket_type.remaining, 10);
    assert.equal(tt.ticket_type.event_id, ev.event.id);
    const o = expectOk(
      await api<{ order: Order }>("POST", `/api/events/${other.event.id}/orders`, {
        token,
        idem: key(),
        body: { items: [{ ticket_type_id: other.tt.id, quantity: 2, unit_price_cents: 0 }], status: "paid", total_cents: 0, user_id: other.owner.user.id },
      }),
      201,
    );
    assert.equal(o.order.status, "pending");
    assert.equal(o.order.total_cents, 2 * other.tt.price_cents);
    assert.equal(o.order.user_id, reg.body.user.id);
    const patched = expectOk(await api<{ event: Event }>("PATCH", `/api/orgs/${other.org.id}/events/${other.event.id}`, { token: other.owner.token, body: { status: "cancelled", org_id: org.org.id } }));
    assert.equal(patched.event.status, "published");
    assert.equal(patched.event.org_id, other.org.id);
  });

  test("C-555 C-038 malformed JSON sent to a route that takes no body is 400 validation_error and the action does not happen", async () => {
    const w = await world();
    const draft = await createEvent(w.owner.token, w.org.id);
    await createTicketType(w.owner.token, w.org.id, draft.id);
    const pending = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const cases: Target[] = [
      { method: "POST", path: `/api/orgs/${w.org.id}/events/${draft.id}/publish`, token: w.owner.token },
      { method: "POST", path: `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, token: w.owner.token },
      { method: "POST", path: `/api/orders/${pending.order.id}/cancel`, token: w.buyer.token },
      { method: "POST", path: "/api/auth/logout", token: w.buyer.token },
    ];
    for (const t of cases) {
      for (const raw of ['{"a": ', "not json", "{'a':1}"]) expectError(await send(t, raw), 400, "validation_error");
    }
    const ev = (id: string) => api<{ event: Event }>("GET", `/api/orgs/${w.org.id}/events/${id}`, { token: w.owner.token });
    assert.equal(expectOk(await ev(draft.id)).event.status, "draft");
    assert.equal(expectOk(await ev(w.event.id)).event.status, "published");
    assert.equal(expectOk(await api<{ order: Order }>("GET", `/api/orders/${pending.order.id}`, { token: w.buyer.token })).order.status, "pending");
    expectOk(await api("GET", "/api/me", { token: w.buyer.token }));
  });

  test("C-019 C-555 an empty body or {} sent as application/json to a route that takes no body is accepted", async () => {
    const w = await world();
    const drafts = [await createEvent(w.owner.token, w.org.id), await createEvent(w.owner.token, w.org.id)];
    for (const d of drafts) await createTicketType(w.owner.token, w.org.id, d.id);
    const orders = [
      await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]),
      await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]),
    ];
    const extra = await register();
    const second = await register();
    const raws = ["", "{}"];
    for (const [i, raw] of raws.entries()) {
      const d = drafts[i]?.id ?? "";
      const pub = await send({ method: "POST", path: `/api/orgs/${w.org.id}/events/${d}/publish`, token: w.owner.token }, raw);
      assert.equal(pub.status, 200, `${pub.req} with body ${JSON.stringify(raw)} -> ${pub.status} ${pub.text.slice(0, 200)}`);
      const o = orders[i]?.order.id ?? "";
      const can = await send({ method: "POST", path: `/api/orders/${o}/cancel`, token: w.buyer.token }, raw);
      assert.equal(can.status, 200, `${can.req} with body ${JSON.stringify(raw)} -> ${can.status} ${can.text.slice(0, 200)}`);
      const who = i === 0 ? extra : second;
      const out = await send({ method: "POST", path: "/api/auth/logout", token: who.token }, raw);
      assert.equal(out.status, 204, `${out.req} with body ${JSON.stringify(raw)} -> ${out.status} ${out.text.slice(0, 200)}`);
      expectError(await api("GET", "/api/me", { token: who.token }), 401, "unauthenticated");
    }
  });

  test("C-047 C-082 a JSON body over 1 MB is 413 payload_too_large on every JSON body route", async () => {
    const w = await world();
    const big = "y".repeat(1_100_000);
    for (const t of await targets(w)) {
      const res = await api(t.method, t.path, { token: t.token, idem: t.idem ? key() : undefined, body: { name: big, items: [] } });
      expectError(res, 413, "payload_too_large");
    }
    await stillHealthy(w.owner.token);
  });
});
