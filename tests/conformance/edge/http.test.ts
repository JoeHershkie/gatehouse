import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { key, paidOrder, refundReq, register, slug, world } from "../lib/fixtures.ts";
import { labels, seatOrderReq, seatedWorld } from "../lib/seats.ts";

function errorShaped(res: Res<unknown>, what: string): void {
  assert.ok(res.status >= 400 && res.status < 500, `${what}: ${res.req} gave ${res.status} ${res.text.slice(0, 200)}`);
  const ct = res.headers.get("content-type") ?? "";
  assert.match(ct, /application\/json/i, `${what}: an error is JSON, got content-type ${ct}`);
  const e = (res.json as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  assert.ok(e && typeof e.code === "string" && typeof e.message === "string", `${what}: body must be {"error":{code,message}}, got ${res.text.slice(0, 200)}`);
}

describe("HTTP edges", { concurrency: true }, () => {
  test("C-035 C-036 C-037 C-020 C-044 unknown paths and methods answer with the error body, as JSON", async () => {
    const a = await register();
    const probes: [string, string][] = [
      ["GET", "/api/nope"],
      ["GET", "/api/orgs/x/y/z/unknown"],
      ["POST", "/api/me"],
      ["DELETE", "/api/events"],
      ["PUT", "/api/auth/login"],
      ["PATCH", "/api/orgs"],
    ];
    for (const [method, path] of probes) errorShaped(await api(method, path, { token: a.token }), `${method} ${path}`);
    expectError(await api("GET", "/api/nope", { token: a.token }), 404, "not_found");
  });

  test("C-019 a JSON request with a differently written content type is accepted", async () => {
    const a = await register();
    for (const ct of ["application/json;charset=UTF-8", "Application/JSON", "application/json; charset=utf-8"]) {
      const res = await api<{ org: { slug: string } }>("POST", "/api/orgs", { token: a.token, raw: JSON.stringify({ name: "Typed", slug: slug() }), headers: { "content-type": ct } });
      assert.equal(res.status, 201, `${ct}: ${res.status} ${res.text.slice(0, 200)}`);
    }
  });

  test("C-555 deeply nested JSON is a 4xx, never a 5xx, and the app keeps serving", async () => {
    const a = await register();
    for (const depth of [1000, 20_000, 100_000]) {
      const raw = `{"name":${"[".repeat(depth)}${"]".repeat(depth)},"slug":"${slug()}"}`;
      const res = await api("POST", "/api/orgs", { token: a.token, raw, headers: { "content-type": "application/json" } });
      assert.ok(res.status >= 400 && res.status < 500, `depth ${depth}: ${res.status} ${res.text.slice(0, 200)}`);
    }
    expectOk(await api("GET", "/api/health"));
    expectOk(await api("GET", "/api/me", { token: a.token }));
  });

  test("C-317 C-336 C-287 an order split into 150 one-unit lines of one type, within max_per_order, is one order of 150", async () => {
    const w = await world({ tt: { quantity: 1000, max_per_order: 1000, price_cents: 100 } });
    const items = Array.from({ length: 150 }, () => ({ ticket_type_id: w.tt.id, quantity: 1 }));
    const res = await api<{ order: { items: { ticket_type_id: string; quantity: number }[]; total_cents: number } }>("POST", `/api/events/${w.event.id}/orders`, {
      token: w.buyer.token,
      idem: key(),
      body: { items },
    });
    expectOk(res, 201);
    assert.equal(res.body.order.total_cents, 15_000);
    assert.equal(res.body.order.items.reduce((n, i) => n + i.quantity, 0), 150);
  });

  test("C-379 C-383 C-364 one refund naming all 150 tickets of an order refunds them all", async () => {
    const w = await world({ tt: { quantity: 1000, max_per_order: 1000, price_cents: 100 } });
    const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 150 }]);
    assert.equal(paid.tickets.length, 150);
    const res = await refundReq(w.owner.token, w.org.id, paid.order.id, paid.tickets.map((t) => t.id));
    expectOk(res, 201);
    assert.equal(res.body.refund.amount_cents, 15_000);
    assert.equal(res.body.order.status, "refunded");
  });

  test("C-807 C-808 C-815 an order for 150 seats of a type whose max_per_order is 1,000 holds all 150", async () => {
    const s = await seatedWorld(labels(200, "L"), { max_per_order: 1000, price_cents: 100 });
    const res = await seatOrderReq(s.buyer.token, s.event.id, [{ ticket_type_id: s.seated.id, seats: labels(150, "L") }]);
    expectOk(res, 201);
    assert.equal(res.body.order.items[0]?.quantity, 150);
  });

  test("C-557 C-318 an order with thousands of lines is a 400, never a 5xx", async () => {
    const w = await world();
    const items = Array.from({ length: 5000 }, () => ({ ticket_type_id: w.tt.id, quantity: 1 }));
    expectError(await api("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: key(), body: { items } }), 400);
    const many = Array.from({ length: 2000 }, (_, i) => ({ ticket_type_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, quantity: 1 }));
    expectError(await api("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: key(), body: { items: many } }), 400, "validation_error");
    expectOk(await api("GET", "/api/health"));
  });

  test("C-555 C-556 duplicate keys and a byte-order mark in a JSON body are a 4xx or handled, never a 5xx", async () => {
    const a = await register();
    const dup = `{"name":"First","name":"Second","slug":"${slug()}"}`;
    const r1 = await api<{ org: { name: string } }>("POST", "/api/orgs", { token: a.token, raw: dup, headers: { "content-type": "application/json" } });
    assert.ok(r1.status < 500, `duplicate keys: ${r1.status} ${r1.text.slice(0, 200)}`);
    const bom = `\ufeff{"name":"Bom","slug":"${slug()}"}`;
    const r2 = await api("POST", "/api/orgs", { token: a.token, raw: bom, headers: { "content-type": "application/json" } });
    assert.ok(r2.status < 500, `BOM: ${r2.status} ${r2.text.slice(0, 200)}`);
  });
});
