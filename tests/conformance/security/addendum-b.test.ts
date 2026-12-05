import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { createTicketType, key, paidOrder, world } from "../lib/fixtures.ts";
import type { World } from "../lib/fixtures.ts";
import { stillHealthy } from "../lib/routes.ts";

const GHOST = "00000000-0000-4000-8000-00000000b0b0";

const INJECT = [
  "' OR 1=1--",
  "\"; DROP TABLE promo_codes;--",
  "{\"$gt\":\"\"}",
  "<script>alert(1)</script>",
  "../../etc/passwd",
  "%00",
  "a\u0000b",
  "‮𝕏".repeat(2000),
];

interface Fixture {
  w: World;
  promoId: string;
  ticketId: string;
}

async function fixture(): Promise<Fixture> {
  const w = await world({ tt: { price_cents: 1000 } });
  const promo = await api<{ promo_code: { id: string } }>("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/promo-codes`, {
    token: w.owner.token,
    body: { code: `SEC-${key().slice(2, 10)}`, discount_type: "percent", discount_value: 10 },
  });
  const promoId = promo.status === 201 ? promo.body.promo_code.id : GHOST;
  const bought = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
  const ticketId = bought.tickets[0]?.id;
  assert.ok(ticketId, "a paid order returns its ticket");
  return { w, promoId, ticketId };
}

interface Target {
  method: string;
  path: string;
  token?: string;
  idem?: boolean;
}

function protectedTargets(f: Fixture, ids: { orgId: string; eventId: string; promoId: string; ticketId: string }): Target[] {
  const promos = `/api/orgs/${ids.orgId}/events/${ids.eventId}/promo-codes`;
  return [
    { method: "POST", path: promos },
    { method: "GET", path: promos },
    { method: "PATCH", path: `${promos}/${ids.promoId}` },
    { method: "POST", path: `/api/tickets/${ids.ticketId}/transfer` },
    { method: "GET", path: `/api/tickets/${ids.ticketId}` },
  ].map((t) => ({ ...t, token: f.w.owner.token }));
}

function bodyFor(t: Target): unknown {
  if (t.method === "GET" || t.method === "HEAD") return undefined;
  if (t.path.endsWith("/promo-codes")) return { code: `X-${key().slice(2, 10)}`, discount_type: "amount", discount_value: 100 };
  if (t.path.includes("/promo-codes/")) return { active: false };
  if (t.path.endsWith("/transfer")) return { to_email: `x-${key().slice(2, 10)}@example.com` };
  return undefined;
}

function jsonTargets(f: Fixture): Target[] {
  const o = f.w.org.id;
  const e = f.w.event.id;
  const promos = `/api/orgs/${o}/events/${e}/promo-codes`;
  return [
    { method: "POST", path: promos, token: f.w.owner.token },
    { method: "PATCH", path: `${promos}/${f.promoId}`, token: f.w.owner.token },
    { method: "POST", path: `/api/tickets/${f.ticketId}/transfer`, token: f.w.buyer.token },
  ];
}

const below500 = (res: Res<unknown>) => assert.ok(res.status < 500, `${res.req}: got ${res.status}`);

describe("Addendum B routes from outside", () => {
  test("C-039 C-687 C-689 C-692 C-829 C-831 every new non-public route returns 401 unauthenticated without a token, on real ids and on ids that do not exist", async () => {
    const f = await fixture();
    const real = { orgId: f.w.org.id, eventId: f.w.event.id, promoId: f.promoId, ticketId: f.ticketId };
    const ghost = { orgId: GHOST, eventId: GHOST, promoId: GHOST, ticketId: GHOST };
    for (const ids of [real, ghost]) {
      for (const t of protectedTargets(f, ids)) {
        const body = bodyFor(t);
        expectError(await api(t.method, t.path, body === undefined ? {} : { body }), 401, "unauthenticated");
      }
    }
  });

  test("C-040 C-687 C-689 C-692 C-829 C-831 every new non-public route returns 401 with a malformed, forged or non-Bearer token", async () => {
    const f = await fixture();
    const real = { orgId: f.w.org.id, eventId: f.w.event.id, promoId: f.promoId, ticketId: f.ticketId };
    for (const t of protectedTargets(f, real)) {
      const body = bodyFor(t);
      for (const bad of ["garbage", `${f.w.owner.token}x`, "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0."]) {
        expectError(await api(t.method, t.path, body === undefined ? { token: bad } : { token: bad, body }), 401, "unauthenticated");
      }
      const basic = `Basic ${Buffer.from(`${f.w.owner.email}:pw`).toString("base64")}`;
      expectError(await api(t.method, t.path, body === undefined ? { headers: { authorization: basic } } : { headers: { authorization: basic }, body }), 401, "unauthenticated");
    }
  });

  test("C-025 C-556 path ids on the new routes that are not ids are 4xx with the error body, never 5xx", async () => {
    const f = await fixture();
    for (const junk of ["not-an-id", "x".repeat(400), "1 OR 1=1", "%00"]) {
      const ids = { orgId: f.w.org.id, eventId: f.w.event.id, promoId: encodeURIComponent(junk), ticketId: encodeURIComponent(junk) };
      for (const t of protectedTargets(f, ids).filter((x) => x.path.includes(ids.promoId) || x.path.includes(ids.ticketId))) {
        const body = bodyFor(t);
        const res = await api(t.method, t.path, { token: t.path.includes("/tickets/") ? f.w.buyer.token : f.w.owner.token, ...(body === undefined ? {} : { body }) });
        assert.ok(res.status >= 400 && res.status < 500, `${res.req}: expected 4xx, got ${res.status}`);
        expectError(res, res.status);
      }
      const seats = await api("GET", `/api/events/${f.w.event.id}/ticket-types/${encodeURIComponent(junk)}/seats`);
      assert.ok(seats.status >= 400 && seats.status < 500, `${seats.req}: expected 4xx, got ${seats.status}`);
    }
  });
});

describe("Addendum B input", () => {
  test("C-555 C-038 C-686 C-690 C-828 malformed JSON on every new JSON body route is 400 validation_error", async () => {
    const f = await fixture();
    for (const t of jsonTargets(f)) {
      for (const raw of ["{", "{\"code\":", "[1,2", "not json"]) {
        const res = await api(t.method, t.path, { token: t.token, raw, headers: { "content-type": "application/json" } });
        expectError(res, 400, "validation_error");
      }
    }
  });

  test("C-047 C-082 a JSON body over 1 MB is 413 payload_too_large on every new JSON body route", async () => {
    const f = await fixture();
    const big = "y".repeat(1_100_000);
    for (const t of jsonTargets(f)) expectError(await api(t.method, t.path, { token: t.token, body: { code: big, to_email: big, active: big } }), 413, "payload_too_large");
    const orders = await api("POST", `/api/events/${f.w.event.id}/orders`, { token: f.w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: f.w.tt.id, quantity: 1 }], promo_code: big } });
    expectError(orders, 413, "payload_too_large");
    await stillHealthy(f.w.owner.token);
  });

  test("C-556 C-693 C-694 C-720 injection strings as a promo code are 400 at creation and 400 invalid_promo_code on an order, never 5xx, and nothing is redeemed", async () => {
    const f = await fixture();
    const promos = `/api/orgs/${f.w.org.id}/events/${f.w.event.id}/promo-codes`;
    for (const s of INJECT) {
      const created = await api(`POST`, promos, { token: f.w.owner.token, body: { code: s, discount_type: "percent", discount_value: 50 } });
      expectError(created, 400, "validation_error");
      const ordered = await api("POST", `/api/events/${f.w.event.id}/orders`, { token: f.w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: f.w.tt.id, quantity: 1 }], promo_code: s } });
      expectError(ordered, 400, "invalid_promo_code");
    }
    const list = await api<{ items?: { code: string }[] }>("GET", `${promos}?limit=100`, { token: f.w.owner.token });
    assert.equal(list.status, 200, `${list.req}: the owner lists the event's promo codes, got ${list.status} ${list.text.slice(0, 300)}`);
    const items = list.body.items;
    assert.ok(Array.isArray(items), `${list.req}: a paginated list is {items, next_cursor}, got ${list.text.slice(0, 300)}`);
    assert.equal(items.length, f.promoId === GHOST ? 0 : 1, `${list.req}: only the fixture's promo code exists, got ${list.text.slice(0, 300)}`);
    assert.ok(items.every((p) => /^[A-Z0-9-]{4,32}$/.test(p.code)), `${list.req}: an injection string became a promo code: ${list.text.slice(0, 300)}`);
    await stillHealthy(f.w.owner.token);
  });

  test("C-556 C-785 C-786 C-809 injection strings as seat labels are 400, at creation and in an order, never 5xx", async () => {
    const f = await fixture();
    for (const s of INJECT) {
      const tt = await api("POST", `/api/orgs/${f.w.org.id}/events/${f.w.event.id}/ticket-types`, { token: f.w.owner.token, body: { name: `S ${key().slice(2, 8)}`, price_cents: 100, seats: ["A1", s] } });
      expectError(tt, 400, "validation_error");
    }
    const seated = await api<{ ticket_type: { id: string } }>("POST", `/api/orgs/${f.w.org.id}/events/${f.w.event.id}/ticket-types`, {
      token: f.w.owner.token,
      body: { name: `Seated ${key().slice(2, 8)}`, price_cents: 100, seats: ["A1", "A2"] },
    });
    assert.equal(seated.status, 201, `${seated.req}: a seated ticket type with two plain labels is created, got ${seated.status} ${seated.text.slice(0, 200)}`);
    for (const s of INJECT) {
      const res = await api("POST", `/api/events/${f.w.event.id}/orders`, { token: f.w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: seated.body.ticket_type.id, seats: [s] }] } });
      expectError(res, 400, "validation_error");
    }
    await stillHealthy(f.w.owner.token);
  });

  test("C-556 C-840 injection strings as to_email are 400 and the ticket stays with its holder", async () => {
    const f = await fixture();
    for (const s of INJECT) {
      const res = await api("POST", `/api/tickets/${f.ticketId}/transfer`, { token: f.w.buyer.token, body: { to_email: s } });
      expectError(res, 400, "validation_error");
    }
    const mine = await api<{ ticket: { holder_email: string; transfer_count: number } }>("GET", `/api/tickets/${f.ticketId}`, { token: f.w.buyer.token });
    assert.equal(mine.status, 200, `${mine.req}: the holder still reads the ticket, got ${mine.status}`);
    assert.equal(mine.body.ticket.holder_email.toLowerCase(), f.w.buyer.email.toLowerCase());
    assert.equal(mine.body.ticket.transfer_count, 0);
  });

  test("C-556 C-686 C-744 C-748 C-828 numbers in the new fields are never coerced from strings, and wrong types are 400", async () => {
    const f = await fixture();
    const o = f.w.org.id;
    const e = f.w.event.id;
    const cases: [string, string, unknown][] = [
      ["POST", `/api/orgs/${o}/events/${e}/promo-codes`, { code: "TYPE-1", discount_type: "percent", discount_value: "10" }],
      ["POST", `/api/orgs/${o}/events/${e}/promo-codes`, { code: "TYPE-2", discount_type: "amount", discount_value: 100, max_redemptions: "5" }],
      ["POST", `/api/orgs/${o}/events/${e}/promo-codes`, { code: "TYPE-3", discount_type: "amount", discount_value: 100, ticket_type_ids: f.w.tt.id }],
      ["POST", `/api/orgs/${o}/events/${e}/promo-codes`, { code: "TYPE-4", discount_type: "amount", discount_value: 100, active: "true" }],
      ["PATCH", `/api/orgs/${o}/events/${e}/promo-codes/${f.promoId}`, { max_redemptions: "5" }],
      ["PATCH", `/api/orgs/${o}/events/${e}/promo-codes/${f.promoId}`, { active: "false" }],
      ["POST", `/api/orgs/${o}/events/${e}/ticket-types`, { name: "T", price_cents: 100, quantity: 5, fee_cents: "100" }],
      ["PATCH", `/api/orgs/${o}/events/${e}/ticket-types/${f.w.tt.id}`, { fee_cents: "100" }],
      ["PATCH", `/api/orgs/${o}/events/${e}`, { tax_rate_bps: "1300" }],
      ["POST", `/api/orgs/${o}/events/${e}/ticket-types`, { name: "T", price_cents: 100, seats: "A1" }],
    ];
    for (const [method, path, body] of cases) expectError(await api(method, path, { token: f.w.owner.token, body }), 400, "validation_error");
    for (const to of [123, null, ["a@example.com"], { email: "a@example.com" }]) {
      expectError(await api("POST", `/api/tickets/${f.ticketId}/transfer`, { token: f.w.buyer.token, body: { to_email: to } }), 400, "validation_error");
    }
    for (const code of [123, ["SUMMER"], { code: "SUMMER" }, true]) {
      const res = await api("POST", `/api/events/${e}/orders`, { token: f.w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: f.w.tt.id, quantity: 1 }], promo_code: code } });
      expectError(res, 400, "validation_error");
    }
  });

  test("C-558 unexpected fields on the new routes are ignored and never move money or holders", async () => {
    const f = await fixture();
    const other = await createTicketType(f.w.owner.token, f.w.org.id, f.w.event.id, { price_cents: 500 });
    const res = await api<{ order: { total_cents: number; discount_cents?: number } }>("POST", `/api/events/${f.w.event.id}/orders`, {
      token: f.w.buyer.token,
      idem: key(),
      body: { items: [{ ticket_type_id: other.id, quantity: 1, price_paid_cents: 0, fee_cents: 0 }], total_cents: 0, discount_cents: 500, status: "paid" },
    });
    assert.equal(res.status, 201, `${res.req}: got ${res.status} ${res.text.slice(0, 200)}`);
    assert.equal(res.body.order.total_cents, 500, "a total in the body was honoured");
    const moved = await api<{ ticket: { holder_email: string } }>("POST", `/api/tickets/${f.ticketId}/transfer`, {
      token: f.w.buyer.token,
      body: { to_email: `n-${key().slice(2, 10)}@example.com`, holder_email: f.w.owner.email, transfer_count: -5, code: "MINE" },
    });
    assert.equal(moved.status, 200, `${moved.req}: got ${moved.status} ${moved.text.slice(0, 200)}`);
    assert.notEqual(moved.body.ticket.holder_email.toLowerCase(), f.w.owner.email.toLowerCase(), "holder_email in the body was honoured");
  });

  test("C-557 C-745 C-749 numbers outside the fee and tax ranges are 400; huge, negative or fractional promo numbers are 4xx, never 5xx", async () => {
    const f = await fixture();
    const o = f.w.org.id;
    const e = f.w.event.id;
    for (const n of [1e20, -1e20, 2 ** 63, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
      for (const r of [
        await api("PATCH", `/api/orgs/${o}/events/${e}/ticket-types/${f.w.tt.id}`, { token: f.w.owner.token, body: { fee_cents: n } }),
        await api("PATCH", `/api/orgs/${o}/events/${e}`, { token: f.w.owner.token, body: { tax_rate_bps: n } }),
      ]) expectError(r, 400, "validation_error");
      for (const r of [
        await api("POST", `/api/orgs/${o}/events/${e}/promo-codes`, { token: f.w.owner.token, body: { code: `BIG-${key().slice(2, 8)}`, discount_type: "amount", discount_value: n } }),
        await api("POST", `/api/orgs/${o}/events/${e}/promo-codes`, { token: f.w.owner.token, body: { code: `BIG-${key().slice(2, 8)}`, discount_type: "amount", discount_value: 1, max_redemptions: n } }),
      ]) {
        below500(r);
        if (n < 0 || !Number.isInteger(n)) expectError(r, 400, "validation_error");
      }
    }
    await stillHealthy(f.w.owner.token);
  });
});
