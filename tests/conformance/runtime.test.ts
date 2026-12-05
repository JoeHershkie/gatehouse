import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk, expectStatus, BASE_URL } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { addMember, createEvent, createOrg, createTicketType, register, uid, world } from "./lib/fixtures.ts";
import { paidFor } from "./lib/hooks.ts";
import type { Org, User } from "./lib/fixtures.ts";

const GHOST = "00000000-0000-4000-8000-000000000000";

describe("runtime contract", () => {
  test("C-011 C-012 the API answers under /api on the base URL", async () => {
    assert.ok(BASE_URL.startsWith("http"), "base URL");
    const res = await api("GET", "/api/health");
    expectStatus(res, 200);
  });

  test("C-013 C-014 GET /api/health returns 200 with body {status: ok}", async () => {
    const res = await api("GET", "/api/health");
    expectStatus(res, 200);
    assert.deepEqual(res.json, { status: "ok" });
  });

  test("C-019 C-020 a JSON request is accepted and the response is application/json", async () => {
    const res = await api("POST", "/api/auth/register", {
      headers: { "content-type": "application/json; charset=utf-8" },
      raw: JSON.stringify({ email: `json-${uid()}@example.com`, password: "long-enough-pw", name: "J" }),
    });
    expectStatus(res, 201);
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
    const err = await api("GET", "/api/me");
    assert.match(err.headers.get("content-type") ?? "", /^application\/json/, "error responses are JSON too");
  });

  test("C-021 money fields are integers in cents", async () => {
    const w = await world({ tt: { price_cents: 1999 } });
    assert.equal(w.tt.price_cents, 1999);
    assert.ok(Number.isInteger(w.tt.price_cents));
    const res = await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types`, {
      token: w.owner.token,
      body: { name: "frac", price_cents: 19.99, quantity: 5 },
    });
    expectError(res, 400, "validation_error");
  });

  test("C-022 C-023 timestamps in responses are UTC ISO 8601 with a Z suffix", async () => {
    const w = await world();
    expectIso(w.owner.user.created_at, "user.created_at");
    expectIso(w.org.created_at, "org.created_at");
    expectIso(w.event.starts_at, "event.starts_at");
    expectIso(w.event.ends_at, "event.ends_at");
    expectIso(w.event.created_at, "event.created_at");
    expectIso(w.tt.created_at, "ticket_type.created_at");
  });

  test("C-024 C-025 ids are opaque strings that are not sequential or guessable", async () => {
    const a = await register();
    const b = await register();
    for (const id of [a.user.id, b.user.id]) {
      assert.equal(typeof id, "string");
      assert.ok(id.length >= 16, `id ${id} is too short to be unguessable`);
      assert.ok(!/^\d+$/.test(id), `id ${id} is numeric`);
    }
    assert.notEqual(a.user.id, b.user.id);
    const common = [...a.user.id].findIndex((c, i) => c !== b.user.id[i]);
    assert.ok(common < a.user.id.length - 4, "consecutive ids differ only in their last characters");
  });

  test("C-026 an authenticated request sends Authorization: Bearer <token>", async () => {
    const a = await register();
    expectOk(await api("GET", "/api/me", { token: a.token }));
    expectError(await api("GET", "/api/me", { headers: { authorization: `Token ${a.token}` } }), 401, "unauthenticated");
    expectError(await api("GET", "/api/me", { headers: { authorization: a.token } }), 401, "unauthenticated");
  });
});

describe("error format and statuses", () => {
  test("C-035 C-036 C-037 a non-2xx response has body {error: {code, message}} with strings", async () => {
    for (const res of [
      await api("GET", "/api/me"),
      await api("GET", `/api/events/${GHOST}`),
      await api("POST", "/api/auth/register", { body: {} }),
    ]) {
      assert.ok(res.status >= 400);
      const e = (res.json as { error?: { code?: unknown; message?: unknown } } | null)?.error;
      assert.ok(e && typeof e === "object", `${res.req}: missing error object: ${res.text}`);
      assert.equal(typeof e.code, "string");
      assert.equal(typeof e.message, "string");
    }
  });

  test("C-038 C-056 C-084 invalid input is 400 validation_error", async () => {
    expectError(await api("POST", "/api/auth/register", { body: { email: "not-an-email", password: "long-enough-pw", name: "x" } }), 400, "validation_error");
    expectError(await api("POST", "/api/auth/register", { body: { email: `x-${uid()}@example.com`, password: "long-enough-pw" } }), 400, "validation_error");
  });

  test("C-039 C-061 a missing token is 401 unauthenticated", async () => {
    expectError(await api("GET", "/api/me"), 401, "unauthenticated");
    expectError(await api("GET", "/api/orgs"), 401, "unauthenticated");
  });

  test("C-040 an invalid token is 401 unauthenticated", async () => {
    expectError(await api("GET", "/api/me", { token: "not-a-real-token" }), 401, "unauthenticated");
    const a = await register();
    expectError(await api("GET", "/api/me", { token: `${a.token}x` }), 401, "unauthenticated");
    expectError(await api("GET", "/api/me", { token: "" }), 401, "unauthenticated");
  });

  test("C-043 C-063 C-143 an allowed-to-see member forbidden from an action gets 403 forbidden", async () => {
    const w = await world();
    expectError(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.staff.token }), 403, "forbidden");
  });

  test("C-044 C-064 a resource that does not exist is 404 not_found", async () => {
    const a = await register();
    expectError(await api("GET", `/api/orgs/${GHOST}`, { token: a.token }), 404, "not_found");
    expectError(await api("GET", `/api/events/${GHOST}`), 404, "not_found");
    expectError(await api("GET", `/api/orders/${GHOST}`, { token: a.token }), 404, "not_found");
  });

  test("C-045 C-144 a caller who may not see a resource gets 404 not_found", async () => {
    const w = await world();
    const stranger = await register();
    expectError(await api("GET", `/api/orgs/${w.org.id}`, { token: stranger.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: stranger.token }), 404, "not_found");
  });

  test("C-046 C-065 a state conflict is 409 with a spec code", async () => {
    const a = await register();
    expectError(await api("POST", "/api/auth/register", { body: { email: a.email, password: "long-enough-pw", name: "dup" } }), 409, "email_taken");
  });

  test("C-047 C-082 a JSON body over 1 MB is 413 payload_too_large", async () => {
    const big = "x".repeat(1_100_000);
    expectError(await api("POST", "/api/auth/register", { body: { email: `big-${uid()}@example.com`, password: "long-enough-pw", name: big } }), 413, "payload_too_large");
  });

  test("C-049 C-050 cross-tenant access is 404, never 403, by either path", async () => {
    const a = await world();
    const b = await world();
    expectError(await api("GET", `/api/orgs/${b.org.id}/events/${b.event.id}`, { token: a.owner.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${a.org.id}/events/${b.event.id}`, { token: a.owner.token }), 404, "not_found");
    expectError(await api("POST", `/api/orgs/${b.org.id}/events/${b.event.id}/cancel`, { token: a.staff.token }), 404, "not_found");
    expectError(await api("POST", `/api/orgs/${a.org.id}/events/${b.event.id}/cancel`, { token: a.owner.token }), 404, "not_found");
    expectError(
      await api("PATCH", `/api/orgs/${a.org.id}/events/${a.event.id}/ticket-types/${b.tt.id}`, { token: a.owner.token, body: { name: "steal" } }),
      404,
      "not_found",
    );
  });

  test("C-051 401 comes before 404", async () => {
    expectError(await api("GET", `/api/orgs/${GHOST}`), 401, "unauthenticated");
    expectError(await api("POST", `/api/orgs/${GHOST}/events`, { body: {} }), 401, "unauthenticated");
  });

  test("C-052 404 comes before 403", async () => {
    const [a, b] = await Promise.all([world(), world()]);
    const paid = await paidFor(b);
    const owned = await api<{ webhook: { id: string } }>("POST", `/api/orgs/${b.org.id}/webhooks`, {
      token: b.owner.token,
      body: { url: "https://example.com/hook", events: ["order.paid"] },
    });
    const hookId = expectOk(owned, 201).webhook.id;
    const ticketIds = paid.tickets.map((t) => t.id);
    const attempts = [
      await api("POST", `/api/orgs/${b.org.id}/events/${b.event.id}/cancel`, { token: a.staff.token }),
      await api("GET", `/api/orgs/${b.org.id}/ledger`, { token: a.staff.token }),
      await api("DELETE", `/api/orgs/${b.org.id}/webhooks/${hookId}`, { token: a.staff.token }),
      await api("POST", `/api/orgs/${b.org.id}/members`, { token: a.staff.token, body: { email: a.staff.email, role: "owner" } }),
      await api("POST", `/api/orgs/${b.org.id}/orders/${paid.order.id}/refunds`, { token: a.staff.token, headers: { "Idempotency-Key": `k-${hookId}` }, body: { ticket_ids: ticketIds } }),
      await api("POST", `/api/orgs/${GHOST}/events/${b.event.id}/cancel`, { token: a.staff.token }),
      await api("GET", `/api/orgs/${GHOST}/ledger`, { token: a.staff.token }),
    ];
    for (const r of attempts) expectError(r, 404, "not_found");
    expectOk(await api("GET", `/api/orgs/${b.org.id}/events/${b.event.id}`, { token: b.owner.token }));
  });

  test("C-052 C-143 staff on an owner-only action get 404 for a target that does not exist and 403 for one that does", async () => {
    const w = await world();
    const paid = await paidFor(w);
    const hookId = expectOk(
      await api<{ webhook: { id: string } }>("POST", `/api/orgs/${w.org.id}/webhooks`, {
        token: w.owner.token,
        body: { url: "https://hooks.gatehouse-test.example/x", events: ["order.paid"] },
      }),
      201,
    ).webhook.id;
    const key = { "Idempotency-Key": `k-${paid.order.id}` };
    const missing = [
      await api("POST", `/api/orgs/${w.org.id}/events/${GHOST}/cancel`, { token: w.staff.token }),
      await api("POST", `/api/orgs/${w.org.id}/orders/${GHOST}/refunds`, { token: w.staff.token, headers: key, body: { ticket_ids: [GHOST] } }),
      await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${GHOST}`, { token: w.staff.token }),
      await api("GET", `/api/orgs/${w.org.id}/webhooks/${GHOST}/deliveries`, { token: w.staff.token }),
      await api("PATCH", `/api/orgs/${w.org.id}/members/${GHOST}`, { token: w.staff.token, body: { role: "owner" } }),
      await api("DELETE", `/api/orgs/${w.org.id}/members/${GHOST}`, { token: w.staff.token }),
    ];
    for (const r of missing) expectError(r, 404, "not_found");
    const present = [
      await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.staff.token }),
      await api("POST", `/api/orgs/${w.org.id}/orders/${paid.order.id}/refunds`, { token: w.staff.token, headers: key, body: { ticket_ids: [paid.tickets[0]?.id] } }),
      await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${hookId}`, { token: w.staff.token }),
      await api("GET", `/api/orgs/${w.org.id}/webhooks/${hookId}/deliveries`, { token: w.staff.token }),
      await api("PATCH", `/api/orgs/${w.org.id}/members/${w.owner.user.id}`, { token: w.staff.token, body: { role: "staff" } }),
      await api("DELETE", `/api/orgs/${w.org.id}/members/${w.owner.user.id}`, { token: w.staff.token }),
    ];
    for (const r of present) expectError(r, 403, "forbidden");
    const after = expectOk(await api<{ order: { status: string } }>("GET", `/api/orders/${paid.order.id}`, { token: w.buyer.token }));
    assert.equal(after.order.status, "paid");
  });

  test("C-053 403 comes before 400", async () => {
    const w = await world();
    expectError(await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.staff.token, body: { email: 5, role: "emperor" } }), 403, "forbidden");
  });

  test("C-054 400 comes before 409", async () => {
    const a = await register();
    expectError(await api("POST", "/api/auth/register", { body: { email: a.email, password: "short", name: "dup" } }), 400, "validation_error");
  });

  test("C-055 every error code returned is one of the spec's codes for its status", async () => {
    const w = await world();
    const results = [
      await api("GET", "/api/me"),
      await api("POST", "/api/auth/register", { body: { email: "bad" } }),
      await api("GET", `/api/orgs/${GHOST}`, { token: w.owner.token }),
      await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.staff.token }),
      await api("POST", "/api/orgs", { token: w.owner.token, body: { name: "x", slug: "Bad Slug" } }),
      await api("POST", "/api/auth/login", { body: { email: w.owner.email, password: "wrong-password-1" } }),
    ];
    for (const r of results) expectError(r, r.status);
  });
});

describe("pagination", () => {
  async function orgsFor(n: number): Promise<{ token: string; orgs: Org[] }> {
    const a = await register();
    const orgs: Org[] = [];
    for (let i = 0; i < n; i++) orgs.push(await createOrg(a.token, `Paged ${i}`));
    return { token: a.token, orgs };
  }

  test("C-085 C-088 C-089 C-090 C-091 limit and cursor page through items; next_cursor is null on the last page", async () => {
    const { token, orgs } = await orgsFor(3);
    const p1 = expectOk(await api<Page<Org>>("GET", "/api/orgs?limit=2", { token }));
    assert.ok(Array.isArray(p1.items));
    assert.equal(p1.items.length, 2);
    assert.equal(typeof p1.next_cursor, "string");
    const p2 = expectOk(await api<Page<Org>>("GET", `/api/orgs?limit=2&cursor=${encodeURIComponent(p1.next_cursor ?? "")}`, { token }));
    assert.equal(p2.items.length, 1);
    assert.equal(p2.next_cursor, null);
    assert.deepEqual([...p1.items, ...p2.items].map((o) => o.id), orgs.map((o) => o.id));
  });

  test("C-092 items come back oldest first", async () => {
    const { token, orgs } = await orgsFor(4);
    const page = expectOk(await api<Page<Org>>("GET", "/api/orgs", { token }));
    assert.deepEqual(page.items.map((o) => o.id), orgs.map((o) => o.id));
    const times = page.items.map((o) => Date.parse(o.created_at));
    assert.deepEqual([...times].sort((x, y) => x - y), times);
  });

  test("C-086 C-087 C-093 the default limit is 50 and a limit over 100 is treated as 100", async () => {
    const a = await register();
    const w = await createOrg(a.token);
    const ids: string[] = [];
    for (let i = 0; i < 101; i += 20) {
      const batch = await Promise.all(Array.from({ length: Math.min(20, 101 - i) }, () => createEvent(a.token, w.id)));
      ids.push(...batch.map((e) => e.id));
    }
    const def = expectOk(await api<Page<{ id: string }>>("GET", `/api/orgs/${w.id}/events`, { token: a.token }));
    assert.equal(def.items.length, 50);
    assert.equal(typeof def.next_cursor, "string");
    for (const lim of ["100", "101", "500"]) {
      const big = expectOk(await api<Page<{ id: string }>>("GET", `/api/orgs/${w.id}/events?limit=${lim}`, { token: a.token }));
      assert.equal(big.items.length, 100, `limit=${lim}`);
      assert.equal(typeof big.next_cursor, "string");
    }
    const one = expectOk(await api<Page<{ id: string }>>("GET", `/api/orgs/${w.id}/events?limit=1`, { token: a.token }));
    assert.equal(one.items.length, 1);
  });

  test("C-094 a limit under 1 is 400", async () => {
    const a = await register();
    for (const lim of ["0", "-1", "-100"]) expectError(await api("GET", `/api/orgs?limit=${lim}`, { token: a.token }), 400, "validation_error");
  });

  test("C-095 a cursor the server did not issue is 400", async () => {
    const { token } = await orgsFor(3);
    const p1 = expectOk(await api<Page<Org>>("GET", "/api/orgs?limit=1", { token }));
    const c = p1.next_cursor ?? "";
    const flipped = c.slice(0, -2) + (c.at(-2) === "A" ? "B" : "A") + c.slice(-1);
    for (const bad of ["garbage", "0", flipped, "eyJzZXEiOjF9"]) {
      expectError(await api("GET", `/api/orgs?limit=1&cursor=${encodeURIComponent(bad)}`, { token }), 400, "validation_error");
    }
  });

  test("C-085 C-089 every list endpoint returns {items, next_cursor}", async () => {
    const w = await world();
    const o = w.org.id;
    const e = w.event.id;
    const paths: [string, string | undefined][] = [
      ["/api/orgs", w.owner.token],
      [`/api/orgs/${o}/members`, w.owner.token],
      [`/api/orgs/${o}/events`, w.owner.token],
      ["/api/events", undefined],
      ["/api/me/orders", w.buyer.token],
      ["/api/me/tickets", w.buyer.token],
      [`/api/orgs/${o}/orders`, w.owner.token],
      [`/api/orgs/${o}/ledger`, w.owner.token],
      [`/api/orgs/${o}/events/${e}/attendees`, w.owner.token],
      [`/api/orgs/${o}/webhooks`, w.owner.token],
    ];
    for (const [p, token] of paths) {
      const page = expectOk(await api<Page<unknown>>("GET", `${p}?limit=5`, { token }));
      assert.ok(Array.isArray(page.items), `${p} items`);
      assert.ok(page.next_cursor === null || typeof page.next_cursor === "string", `${p} next_cursor`);
    }
  });
});

describe("domain roles", () => {
  test("C-096 C-099 any user can create an organization and is an attendee of others", async () => {
    const a = await register();
    const b = await register();
    const org = await createOrg(a.token);
    const ev = await createEvent(a.token, org.id);
    await createTicketType(a.token, org.id, ev.id);
    expectError(await api("GET", `/api/orgs/${org.id}`, { token: b.token }), 404, "not_found");
    const mine = await createOrg(b.token);
    assert.ok(mine.id);
  });

  test("C-097 C-098 a user has exactly one role in an org, owner or staff", async () => {
    const w = await world();
    const members = expectOk(await api<Page<{ user: User; role: string }>>("GET", `/api/orgs/${w.org.id}/members`, { token: w.owner.token }));
    const ids = members.items.map((m) => m.user.id);
    assert.equal(new Set(ids).size, ids.length, "one membership per user");
    for (const m of members.items) assert.ok(["owner", "staff"].includes(m.role), m.role);
    expectError(await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.owner.token, body: { email: w.staff.email, role: "owner" } }), 409, "already_member");
    const other = await register();
    expectError(await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.owner.token, body: { email: other.email, role: "admin" } }), 400, "validation_error");
    await addMember(w.owner.token, w.org.id, other.email, "owner");
  });
});
