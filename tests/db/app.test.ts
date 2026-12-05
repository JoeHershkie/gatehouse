import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../src/app.ts";
import { loadConfig } from "../../src/shared/config.ts";
import { one } from "../../src/shared/db.ts";
import { setCursorKey } from "../../src/shared/pagination.ts";
import { testPool } from "./helpers.ts";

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

test("health is public and returns ok", async () => {
  const res = await app.inject({ method: "GET", url: "/api/health" });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { status: "ok" });
});

test("unknown routes return the error format with 404 not_found", async () => {
  const res = await app.inject({ method: "GET", url: "/api/nope" });
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.json(), { error: { code: "not_found", message: "Not found" } });
});

test("the OpenAPI document is served", async () => {
  const res = await app.inject({ method: "GET", url: "/openapi.json" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json<{ openapi: string }>().openapi, "3.1.0");
});

test("the OpenAPI document marks health as needing no token", async () => {
  const res = await app.inject({ method: "GET", url: "/openapi.json" });
  const doc = res.json<{ paths: Record<string, Record<string, { security?: unknown[] }>> }>();
  assert.deepEqual(doc.paths["/api/health"]?.get?.security, []);
});

test("a user route authenticates before anything else and rejects a missing token with 401", async () => {
  const guarded = await buildApp({ db, config }, [
    { routes: [{ method: "POST", url: "/api/guarded", auth: "user", handler: () => Promise.resolve({ ok: true }) }] },
  ]);
  const res = await guarded.inject({ method: "POST", url: "/api/guarded", payload: "{bad json", headers: { "content-type": "application/json" } });
  assert.equal(res.statusCode, 401);
  assert.equal(res.json<{ error: { code: string } }>().error.code, "unauthenticated");
  await guarded.close();
});

test("a public route missing from the allowlist refuses to register", async () => {
  await assert.rejects(
    buildApp({ db, config }, [{ routes: [{ method: "GET", url: "/api/sneaky", auth: "public", handler: () => Promise.resolve({}) }] }]),
    /not in PUBLIC_ROUTES/,
  );
});

test("an over-long path parameter is a 404 in the error format", async () => {
  const res = await app.inject({ method: "GET", url: `/api/events/${"a".repeat(400)}` });
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.json(), { error: { code: "not_found", message: "Not found" } });
});

test("a NUL byte in a path id is a 404, and a query value holding NUL matches no stored text", async () => {
  let seen: unknown;
  const probe = await buildApp({ db, config }, [
    {
      routes: [
        { method: "GET", url: "/api/events/:eventId", auth: "public", handler: (req) => Promise.resolve({ params: req.params }) },
        { method: "GET", url: "/api/events", auth: "public", handler: (req) => ((seen = req.query), Promise.resolve({})) },
      ],
    },
  ]);
  const res = await probe.inject({ method: "GET", url: "/api/events/ab%00cd" });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json<{ error: { code: string } }>().error.code, "not_found");
  await probe.inject({ method: "GET", url: "/api/events?org=x%00y" });
  const org = (seen as { org: string }).org;
  assert.ok(!org.includes("\u0000"), "Postgres refuses NUL in text");
  assert.notEqual(org, "xy", "dropping NUL would turn a search for x NUL y into a search for xy");
  const hit = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM (VALUES ('xy'), ('axyb'), ('x y')) v(t) WHERE t ILIKE '%' || $1 || '%'", [org]);
  assert.equal(hit?.n, 0);
  await probe.close();
});

test("an oversize JSON body gets a 413 in the error format, not a connection reset", async () => {
  const guarded = await buildApp({ db, config }, [
    { routes: [{ method: "POST", url: "/api/echo", auth: "user", handler: () => Promise.resolve({}) }] },
  ]);
  await guarded.listen({ port: 0, host: "127.0.0.1" });
  const address = guarded.server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (id, email, name, password_hash) VALUES (gen_random_uuid()::text, gen_random_uuid()::text || '@example.test', 'U', 'x') RETURNING id",
  );
  const { issueToken } = await import("../../src/shared/auth.ts");
  const token = await issueToken(db, user.rows[0]?.id ?? "");
  const body = JSON.stringify({ blob: "x".repeat(3 * 1_048_576) });
  for (let i = 0; i < 5; i++) {
    const res = await fetch(`http://127.0.0.1:${port}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body,
    });
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), { error: { code: "payload_too_large", message: "Request too large" } });
  }
  await guarded.close();
});

test("an over-long path parameter on a user route without a token is 401 first, and with a token the id is just not found", async () => {
  const long = "a".repeat(400);
  const res = await app.inject({ method: "GET", url: `/api/orgs/${long}/events` });
  assert.equal(res.statusCode, 401);
  assert.equal(res.json<{ error: { code: string } }>().error.code, "unauthenticated");
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (id, email, name, password_hash) VALUES (gen_random_uuid()::text, gen_random_uuid()::text || '@example.test', 'U', 'x') RETURNING id",
  );
  const { issueToken } = await import("../../src/shared/auth.ts");
  const token = await issueToken(db, user.rows[0]?.id ?? "");
  const authed = await app.inject({ method: "GET", url: `/api/orgs/${long}/events`, headers: { authorization: `Bearer ${token}` } });
  assert.equal(authed.statusCode, 404);
});
