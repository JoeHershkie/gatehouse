import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus } from "../lib/http.ts";
import { register } from "../lib/fixtures.ts";
import { ROUTES, call, fill, tenant } from "../lib/routes.ts";
import type { Ids } from "../lib/routes.ts";

const protectedRoutes = ROUTES.filter((r) => r.access !== "public");
const orgRoutes = ROUTES.filter((r) => r.path.startsWith("/api/orgs/{orgId}"));
const ownerOnly = ROUTES.filter((r) => r.access === "owner");
const buyerOnly = ROUTES.filter((r) => r.access === "buyer");
const withParams = ROUTES.filter((r) => r.path.includes("{"));

describe("route access from outside", () => {
  test("C-039 C-156 C-158 C-162 C-166 C-168 C-170 C-173 C-175 C-177 C-213 C-216 C-219 C-222 C-224 C-226 C-229 C-232 C-290 C-293 C-295 C-297 C-298 C-301 C-304 C-307 C-677 C-678 C-371 C-373 C-376 C-426 C-430 C-433 C-435 C-438 C-680 C-681 C-682 C-683 every non-public route returns 401 unauthenticated without a token", async () => {
    const t = await tenant();
    for (const r of protectedRoutes) expectError(await call(r, { ids: t.ids }), 401, "unauthenticated");
  });

  test("C-039 C-052 without a token, ids that do not exist or are not ids (one over 300 characters) still get 401 on every non-public route", async () => {
    const junk = ["00000000-0000-4000-8000-00000000abcd", "not-an-id", "x".repeat(400), "%00"];
    for (const j of junk) {
      const ids: Ids = { orgId: j, eventId: j, ttId: j, orderId: j, userId: j, webhookId: j, teamId: j, teamUserId: j };
      for (const r of protectedRoutes) expectError(await call(r, { ids }), 401, "unauthenticated");
    }
  });

  test("C-040 C-156 C-158 C-166 C-168 C-170 C-216 C-219 C-301 C-304 C-307 C-678 C-376 C-430 C-435 C-681 C-683 every non-public route returns 401 with a malformed or forged token", async () => {
    const t = await tenant();
    for (const r of protectedRoutes) {
      for (const bad of ["garbage", `${t.w.owner.token}x`, "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0."]) {
        expectError(await call(r, { token: bad, ids: t.ids }), 401, "unauthenticated");
      }
    }
  });

  test("C-151 C-154 C-235 C-239 C-440 public routes answer without a token", async () => {
    const t = await tenant();
    expectOk(await api("GET", "/api/health"));
    expectOk(await api("GET", "/api/events"));
    expectOk(await api("GET", `/api/events/${t.ids.eventId}`));
    const cover = await api("GET", `/api/events/${t.ids.eventId}/cover`);
    assert.notEqual(cover.status, 401, `${cover.req} must not demand a token`);
    const fresh = await register();
    expectOk(await api("POST", "/api/auth/login", { body: { email: fresh.email, password: fresh.password } }));
  });

  test("C-235 C-239 public routes ignore an invalid Authorization header", async () => {
    const t = await tenant();
    expectOk(await api("GET", "/api/events", { token: "garbage" }));
    expectOk(await api("GET", `/api/events/${t.ids.eventId}`, { token: "garbage" }));
  });

  test("C-049 C-050 C-144 C-168 C-170 C-173 C-175 C-177 C-213 C-216 C-219 C-222 C-224 C-226 C-229 C-232 C-307 C-677 C-678 C-426 C-430 C-433 C-435 C-438 C-680 C-681 C-682 C-683 C-637 another tenant's owner gets 404 not_found on every org route, never 403", async () => {
    const a = await tenant();
    const b = await tenant();
    for (const r of orgRoutes) {
      const res = await call(r, { token: a.w.owner.token, ids: b.ids });
      expectError(res, 404, "not_found");
    }
    const still = expectOk(await api<{ org: { id: string } }>("GET", `/api/orgs/${b.ids.orgId}`, { token: b.w.owner.token }));
    assert.equal(still.org.id, b.ids.orgId);
  });

  test("C-049 C-050 a resource of another org reached through the caller's own org path is 404 not_found", async () => {
    const a = await tenant();
    const b = await tenant();
    const mixed: Ids = { ...b.ids, orgId: a.ids.orgId };
    for (const r of orgRoutes.filter((x) => /\{(eventId|ttId|orderId|userId|webhookId|teamId|teamUserId)\}/.test(x.path))) {
      expectError(await call(r, { token: a.w.owner.token, ids: mixed }), 404, "not_found");
    }
  });

  test("C-144 C-147 C-118 C-576 C-583 a plain attendee with no membership gets 404 not_found on every org route", async () => {
    const t = await tenant();
    const outsider = await register();
    for (const r of orgRoutes) expectError(await call(r, { token: outsider.token, ids: t.ids }), 404, "not_found");
  });

  test("C-147 C-569 C-293 C-295 C-297 another user's order is 404 not_found to pay, cancel or read", async () => {
    const t = await tenant();
    const stranger = await register();
    for (const r of buyerOnly) expectError(await call(r, { token: stranger.token, ids: t.ids }), 404, "not_found");
    const mine = expectOk(await api<{ order: { status: string } }>("GET", `/api/orders/${t.ids.orderId}`, { token: t.w.buyer.token }));
    assert.equal(mine.order.status, "pending", "the order is untouched");
  });

  test("C-674 C-671 C-672 C-173 C-175 C-177 C-226 C-677 C-678 C-680 C-681 C-682 C-683 C-579 C-581 C-621 C-636 staff get 403 forbidden on every owner-only route", async () => {
    const t = await tenant();
    for (const r of ownerOnly) expectError(await call(r, { token: t.w.staff.token, ids: t.ids }), 403, "forbidden");
    const ev = expectOk(await api<{ event: { status: string } }>("GET", `/api/orgs/${t.ids.orgId}/events/${t.ids.eventId}`, { token: t.w.owner.token }));
    assert.equal(ev.event.status, "published", "the event was not cancelled by staff");
  });

  test("C-025 C-556 path ids that are not ids are 4xx with the error body, never 5xx", async () => {
    const t = await tenant();
    const junk = ["not-a-uuid", "1", "0", "' OR 1=1--", "../../etc/passwd", "%00", "00000000-0000-0000-0000-000000000000", "x".repeat(300)];
    for (const r of withParams) {
      const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as keyof Ids);
      for (const p of params) {
        for (const j of junk) {
          const ids: Ids = { ...t.ids, [p]: j };
          const token = r.access === "buyer" ? t.w.buyer.token : r.access === "public" ? undefined : t.w.owner.token;
          const res = await call(r, { token, ids });
          assert.ok(res.status >= 400 && res.status < 500, `${r.method} ${fill(r.path, ids)} -> ${res.status} ${res.text.slice(0, 200)}`);
          expectStatus(res, res.status);
          assert.ok(res.err, `${res.req}: error body missing`);
        }
      }
    }
    expectOk(await api("GET", "/api/me", { token: t.w.owner.token }));
  });
});
