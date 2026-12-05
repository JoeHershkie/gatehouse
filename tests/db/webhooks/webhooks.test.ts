import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../../src/app.ts";
import { webhookRoutes } from "../../../src/modules/webhooks/routes.ts";
import { systemResolver } from "../../../src/modules/webhooks/target.ts";
import { claimDue, deliverDue, startDeliveryWorker, type DeliveryOptions } from "../../../src/modules/webhooks/worker.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, addTeamMember, buildEvent, buildOrg, buildTeam, buildUser, setEventTeam } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { many, one } from "../../../src/shared/db.ts";
import { newId } from "../../../src/shared/ids.ts";
import { enqueueWebhookEvent } from "../../../src/shared/outbox.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { testPool } from "../helpers.ts";

interface Received {
  at: number;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const db = testPool();
const allowed = new Set(["127.0.0.1"]);
const config = { ...loadConfig(), logLevel: "silent", webhookAllowedHosts: allowed };
const received: Received[] = [];
let app: FastifyInstance;
let port = 0;

const receiver = http.createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c: string) => (body += c));
  req.on("end", () => {
    received.push({ at: Date.now(), path: req.url ?? "", headers: req.headers, body });
    if (req.url?.startsWith("/fail")) return res.writeHead(500).end();
    if (req.url?.startsWith("/redirect")) return res.writeHead(307, { location: "/ok" }).end();
    if (req.url?.startsWith("/slowish")) return setTimeout(() => res.writeHead(200).end(), 150);
    if (req.url?.startsWith("/slow")) return setTimeout(() => res.writeHead(200).end(), 1000);
    res.writeHead(200).end("ok");
  });
});

const opts = (o: Partial<DeliveryOptions> = {}): DeliveryOptions => ({
  allowedHosts: allowed,
  retryBaseSeconds: 0,
  resolve: systemResolver,
  timeoutMs: 2000,
  leaseSeconds: 30,
  ...o,
});

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, [{ routes: webhookRoutes(systemResolver) }]);
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  port = (receiver.address() as AddressInfo).port;
});
after(async () => {
  receiver.closeAllConnections();
  receiver.close();
  await app.close();
  await db.end();
});
beforeEach(async () => {
  received.length = 0;
  await db.query("UPDATE webhook_deliveries SET state = 'failed' WHERE state = 'pending'");
});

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

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function register(orgId: string, token: string, payload: unknown) {
  return app.inject({ method: "POST", url: `/api/orgs/${orgId}/webhooks`, headers: auth(token), payload: payload as object });
}

async function createHook(orgId: string, token: string, path = "/ok", events = ["order.paid"]) {
  const res = await register(orgId, token, { url: `http://127.0.0.1:${port}${path}`, events });
  assert.equal(res.statusCode, 201, res.body);
  return res.json<{ webhook: { id: string; url: string; events: string[] }; secret: string }>();
}

async function attempts(webhookId: string) {
  return many<{ attempt: number; status_code: number | null }>(
    db,
    "SELECT attempt, status_code FROM webhook_attempts WHERE webhook_id = $1 ORDER BY seq",
    [webhookId],
  );
}

test("an owner registers a webhook and gets the secret once; the list never shows it", async () => {
  const s = await setup();
  const res = await register(s.org.id, s.owner, { url: `http://127.0.0.1:${port}/ok`, events: ["order.paid", "event.cancelled", "order.paid"] });
  assert.equal(res.statusCode, 201);
  const body = res.json<{ webhook: Record<string, unknown>; secret: string }>();
  assert.deepEqual(Object.keys(body).sort(), ["secret", "webhook"]);
  assert.deepEqual(Object.keys(body.webhook).sort(), ["created_at", "events", "id", "org_id", "url"]);
  assert.equal(body.webhook.url, `http://127.0.0.1:${port}/ok`);
  assert.deepEqual(body.webhook.events, ["order.paid", "event.cancelled"]);
  assert.equal(body.webhook.org_id, s.org.id);
  assert.match(String(body.webhook.created_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(body.secret.length >= 32);

  const list = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks`, headers: auth(s.owner) });
  assert.equal(list.statusCode, 200);
  assert.ok(!list.body.includes(body.secret));
  const page = list.json<{ items: Record<string, unknown>[]; next_cursor: string | null }>();
  assert.equal(page.next_cursor, null);
  assert.deepEqual(page.items, [body.webhook]);
});

test("the list is paginated oldest first", async () => {
  const s = await setup();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await createHook(s.org.id, s.owner)).webhook.id);
  const first = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks?limit=2`, headers: auth(s.owner) });
  const p1 = first.json<{ items: { id: string }[]; next_cursor: string }>();
  assert.deepEqual(p1.items.map((w) => w.id), ids.slice(0, 2));
  const second = await app.inject({
    method: "GET",
    url: `/api/orgs/${s.org.id}/webhooks?limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`,
    headers: auth(s.owner),
  });
  const p2 = second.json<{ items: { id: string }[]; next_cursor: string | null }>();
  assert.deepEqual(p2.items.map((w) => w.id), ids.slice(2));
  assert.equal(p2.next_cursor, null);
});

test("staff get 403 and non-members 404 on every webhook route; unknown webhooks are 404 to owner and staff (404 before 403)", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner);
  const routes = [
    { method: "POST" as const, url: `/api/orgs/${s.org.id}/webhooks`, payload: { url: `http://127.0.0.1:${port}/ok`, events: ["order.paid"] } },
    { method: "GET" as const, url: `/api/orgs/${s.org.id}/webhooks` },
    { method: "DELETE" as const, url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}` },
    { method: "GET" as const, url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}/deliveries` },
  ];
  for (const r of routes) {
    const staff = await app.inject({ ...r, headers: auth(s.staff) });
    assert.equal(staff.statusCode, 403, `${r.method} ${r.url}`);
    assert.equal(staff.json<{ error: { code: string } }>().error.code, "forbidden");
    const outsider = await app.inject({ ...r, headers: auth(s.outsider) });
    assert.equal(outsider.statusCode, 404, `${r.method} ${r.url}`);
    const anon = await app.inject({ ...r });
    assert.equal(anon.statusCode, 401);
  }
  const staffInvalid = await register(s.org.id, s.staff, { url: "ftp://x" });
  assert.equal(staffInvalid.statusCode, 403);
  for (const url of [`/api/orgs/${s.org.id}/webhooks/${newId()}`, `/api/orgs/${s.org.id}/webhooks/${newId()}/deliveries`]) {
    const method = url.endsWith("deliveries") ? "GET" : "DELETE";
    assert.equal((await app.inject({ method, url, headers: auth(s.owner) })).statusCode, 404);
    const staff = await app.inject({ method, url, headers: auth(s.staff) });
    assert.equal(staff.statusCode, 404, `staff on an unknown webhook: ${method} ${url}`);
    assert.equal(staff.json<{ error: { code: string } }>().error.code, "not_found");
    assert.equal((await app.inject({ method, url, headers: auth(s.outsider) })).statusCode, 404);
  }
  const other = await setup();
  const foreign = await app.inject({ method: "DELETE", url: `/api/orgs/${other.org.id}/webhooks/${hook.webhook.id}`, headers: auth(other.owner) });
  assert.equal(foreign.statusCode, 404);
});

test("registration rejects bad bodies, non-http schemes and blocked addresses with 400", async () => {
  const s = await setup();
  const bad: unknown[] = [
    {},
    { url: `http://127.0.0.1:${port}/ok` },
    { url: `http://127.0.0.1:${port}/ok`, events: [] },
    { url: `http://127.0.0.1:${port}/ok`, events: ["order.created"] },
    { url: `http://127.0.0.1:${port}/ok`, events: "order.paid" },
    { url: 42, events: ["order.paid"] },
    { url: "ftp://example.com/x", events: ["order.paid"] },
    { url: "file:///etc/passwd", events: ["order.paid"] },
    { url: "not a url", events: ["order.paid"] },
    { url: "http://localhost/x", events: ["order.paid"] },
    { url: "http://10.0.0.1/x", events: ["order.paid"] },
    { url: "http://169.254.169.254/latest/meta-data/", events: ["order.paid"] },
    { url: "http://[::1]/x", events: ["order.paid"] },
    { url: "http://0x0a000001/x", events: ["order.paid"] },
    { url: "http://metadata.google.internal/computeMetadata/v1/", events: ["order.paid"] },
    { url: "http://10.0.0.1.nip.io.invalid/x", events: ["order.paid"] },
  ];
  for (const payload of bad) {
    const res = await register(s.org.id, s.owner, payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.equal(res.json<{ error: { code: string } }>().error.code, "validation_error");
  }
  const malformed = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/webhooks`,
    headers: { ...auth(s.owner), "content-type": "application/json" },
    payload: "{nope",
  });
  assert.equal(malformed.statusCode, 400);
  assert.equal(await one(db, "SELECT 1 FROM webhooks WHERE org_id = $1", [s.org.id]), undefined);
});

test("an event is delivered as a signed POST of the stored payload, and the attempt is listed", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/ok", ["order.paid"]);
  const data = { order: { id: "o1", status: "paid", total_cents: 500 } };
  await enqueueWebhookEvent(db, s.org.id, "order.paid", data, null);
  const before = Math.floor(Date.now() / 1000);
  assert.equal(await deliverDue(db, opts()), 1);
  assert.equal(received.length, 1);
  const got = received[0];
  assert.ok(got);
  assert.equal(got.path, "/ok");
  assert.equal(got.headers["content-type"], "application/json");
  const ts = String(got.headers["x-gatehouse-timestamp"]);
  assert.match(ts, /^\d+$/);
  assert.ok(Math.abs(Number(ts) - before) <= 2);
  const expected = createHmac("sha256", hook.secret).update(`${ts}.${got.body}`).digest("hex");
  assert.equal(got.headers["x-gatehouse-signature"], `sha256=${expected}`);
  const payload = JSON.parse(got.body) as { id: string; type: string; created_at: string; data: unknown };
  assert.deepEqual(Object.keys(payload).sort(), ["created_at", "data", "id", "type"]);
  assert.equal(payload.type, "order.paid");
  assert.deepEqual(payload.data, data);
  assert.ok(!got.body.includes(hook.secret));

  const list = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}/deliveries`, headers: auth(s.owner) });
  assert.equal(list.statusCode, 200);
  const page = list.json<{ items: Record<string, unknown>[]; next_cursor: null }>();
  assert.equal(page.items.length, 1);
  const item = page.items[0];
  assert.ok(item);
  assert.deepEqual(Object.keys(item).sort(), ["attempt", "created_at", "event_id", "id", "status_code", "type"]);
  assert.equal(item.event_id, payload.id);
  assert.equal(item.type, "order.paid");
  assert.equal(item.attempt, 1);
  assert.equal(item.status_code, 200);
  assert.equal(await deliverDue(db, opts()), 0);
});

test("only subscribed webhooks of the org get a delivery", async () => {
  const s = await setup();
  const paid = await createHook(s.org.id, s.owner, "/ok?paid", ["order.paid"]);
  await createHook(s.org.id, s.owner, "/ok?cancelled", ["event.cancelled"]);
  const other = await setup();
  await createHook(other.org.id, other.owner, "/ok?other", ["order.paid"]);
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  assert.equal(await deliverDue(db, opts()), 1);
  assert.deepEqual(received.map((r) => r.path), ["/ok?paid"]);
  assert.equal((await attempts(paid.webhook.id)).length, 1);
});

test("a failing receiver gets 5 attempts in total with the same event id, then the delivery stops", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/fail");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  for (let i = 0; i < 7; i++) await deliverDue(db, opts());
  assert.equal(received.length, 5);
  const ids = new Set(received.map((r) => (JSON.parse(r.body) as { id: string }).id));
  assert.equal(ids.size, 1);
  assert.deepEqual(await attempts(hook.webhook.id), [1, 2, 3, 4, 5].map((attempt) => ({ attempt, status_code: 500 })));
  const row = await one<{ state: string }>(db, "SELECT state FROM webhook_deliveries WHERE webhook_id = $1", [hook.webhook.id]);
  assert.equal(row?.state, "failed");
});

test("retries wait WEBHOOK_RETRY_BASE_SECONDS x 2^(attempt-1) after each failure", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/fail");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  const delays: number[] = [];
  for (let attempt = 1; attempt <= 4; attempt++) {
    await db.query("UPDATE webhook_deliveries SET next_attempt_at = now() WHERE webhook_id = $1", [hook.webhook.id]);
    assert.equal(await deliverDue(db, opts({ retryBaseSeconds: 10 })), 1);
    assert.equal(await deliverDue(db, opts({ retryBaseSeconds: 10 })), 0);
    const row = await one<{ wait: number }>(
      db,
      "SELECT EXTRACT(EPOCH FROM next_attempt_at - now())::float AS wait FROM webhook_deliveries WHERE webhook_id = $1",
      [hook.webhook.id],
    );
    delays.push(Math.round(row?.wait ?? 0));
  }
  assert.deepEqual(delays, [10, 20, 40, 80]);
});

test("a redirect is a failure and is not followed", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/redirect");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  await deliverDue(db, opts());
  assert.deepEqual(received.map((r) => r.path), ["/redirect"]);
  assert.deepEqual(await attempts(hook.webhook.id), [{ attempt: 1, status_code: 307 }]);
});

test("no response within the timeout is a failure with a null status_code", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/slow");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  await deliverDue(db, opts({ timeoutMs: 200 }));
  assert.deepEqual(await attempts(hook.webhook.id), [{ attempt: 1, status_code: null }]);
  const list = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}/deliveries`, headers: auth(s.owner) });
  assert.equal(list.json<{ items: { status_code: unknown }[] }>().items[0]?.status_code, null);
});

test("a host that does not resolve is accepted at registration, and its delivery attempts fail without a connection", async () => {
  const s = await setup();
  const res = await register(s.org.id, s.owner, { url: "https://no-such-host-gatehouse.invalid:8443/hook", events: ["order.paid"] });
  assert.equal(res.statusCode, 201, res.body);
  const hook = res.json<{ webhook: { id: string; url: string } }>();
  assert.equal(hook.webhook.url, "https://no-such-host-gatehouse.invalid:8443/hook");
  const looked: string[] = [];
  const resolve: DeliveryOptions["resolve"] = (host) => {
    looked.push(host);
    return Promise.reject(new Error("ENOTFOUND"));
  };
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  await deliverDue(db, opts({ resolve }));
  assert.deepEqual(looked, ["no-such-host-gatehouse.invalid"]);
  assert.equal(received.length, 0);
  assert.deepEqual(await attempts(hook.webhook.id), [{ attempt: 1, status_code: null }]);
  const pending = await one<{ state: string }>(db, "SELECT state FROM webhook_deliveries WHERE webhook_id = $1", [hook.webhook.id]);
  assert.equal(pending?.state, "pending");
});

test("a host that resolved to nothing at registration and to a blocked address at delivery is never contacted", async () => {
  const s = await setup();
  const res = await register(s.org.id, s.owner, { url: `http://rebinding.invalid:${port}/ok`, events: ["order.paid"] });
  assert.equal(res.statusCode, 201, res.body);
  const hook = res.json<{ webhook: { id: string } }>();
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  await deliverDue(db, opts({ resolve: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]) }));
  assert.equal(received.length, 0);
  assert.deepEqual(await attempts(hook.webhook.id), [{ attempt: 1, status_code: null }]);
});

test("delivery re-checks the address: a blocked host is never contacted", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/ok");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  await deliverDue(db, opts({ allowedHosts: new Set() }));
  assert.equal(received.length, 0);
  assert.deepEqual(await attempts(hook.webhook.id), [{ attempt: 1, status_code: null }]);
});

test("concurrent workers deliver each event exactly once", async () => {
  const s = await setup();
  await createHook(s.org.id, s.owner, "/ok");
  for (let i = 0; i < 10; i++) await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: { n: i } }, null);
  const counts = await Promise.all(Array.from({ length: 6 }, () => deliverDue(db, opts(), 3)));
  let total = counts.reduce((a, b) => a + b, 0);
  while (total < 10) total += await deliverDue(db, opts());
  assert.equal(total, 10);
  assert.equal(received.length, 10);
  const ids = new Set(received.map((r) => (JSON.parse(r.body) as { id: string }).id));
  assert.equal(ids.size, 10);
});

test("the background worker delivers without a request and stops cleanly", async () => {
  const s = await setup();
  await createHook(s.org.id, s.owner, "/ok");
  const worker = startDeliveryWorker(db, { ...opts(), concurrency: 4, pollMs: 50 });
  await enqueueWebhookEvent(db, s.org.id, "ticket.checked_in", { ticket: {} }, null);
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  for (let i = 0; i < 40 && received.length < 1; i++) await new Promise((r) => setTimeout(r, 50));
  await worker.stop();
  assert.equal(received.length, 1);
  assert.equal((JSON.parse(received[0]?.body ?? "{}") as { type: string }).type, "order.paid");
});

test("deleting a webhook returns 204, drops its pending deliveries and removes it from the list", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/ok");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  const del = await app.inject({ method: "DELETE", url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}`, headers: auth(s.owner) });
  assert.equal(del.statusCode, 204);
  assert.equal(del.body, "");
  assert.equal(await deliverDue(db, opts()), 0);
  assert.equal(received.length, 0);
  const list = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks`, headers: auth(s.owner) });
  assert.deepEqual(list.json<{ items: unknown[] }>().items, []);
  const again = await app.inject({ method: "DELETE", url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}`, headers: auth(s.owner) });
  assert.equal(again.statusCode, 404);
});

test("the deliveries list is paginated", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/fail");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: {} }, null);
  for (let i = 0; i < 3; i++) await deliverDue(db, opts());
  const url = `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}/deliveries`;
  const p1 = (await app.inject({ method: "GET", url: `${url}?limit=2`, headers: auth(s.owner) })).json<{ items: { attempt: number }[]; next_cursor: string }>();
  assert.deepEqual(p1.items.map((i) => i.attempt), [1, 2]);
  const p2 = (
    await app.inject({ method: "GET", url: `${url}?limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`, headers: auth(s.owner) })
  ).json<{ items: { attempt: number }[]; next_cursor: string | null }>();
  assert.deepEqual(p2.items.map((i) => i.attempt), [3]);
  assert.equal(p2.next_cursor, null);
  assert.equal((await app.inject({ method: "GET", url: `${url}?limit=0`, headers: auth(s.owner) })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: `${url}?cursor=bogus`, headers: auth(s.owner) })).statusCode, 400);
});

test("events committed together reach one webhook one at a time, in the order they were enqueued", async () => {
  const s = await setup();
  await createHook(s.org.id, s.owner, "/slowish", ["order.refunded", "event.cancelled"]);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    for (let n = 0; n < 3; n++) await enqueueWebhookEvent(client, s.org.id, "order.refunded", { order: { n } }, null);
    await enqueueWebhookEvent(client, s.org.id, "event.cancelled", { event: {} }, null);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  assert.equal(await deliverDue(db, opts()), 4);
  const bodies = received.map((r) => JSON.parse(r.body) as { type: string; data: { order?: { n: number } } });
  assert.deepEqual(
    bodies.map((b) => `${b.type}${b.data.order ? `:${b.data.order.n}` : ""}`),
    ["order.refunded:0", "order.refunded:1", "order.refunded:2", "event.cancelled"],
  );
  for (let i = 1; i < received.length; i++) assert.ok((received[i]?.at ?? 0) - (received[i - 1]?.at ?? 0) >= 140);
});

test("a claim takes only the oldest due delivery of a webhook, and a webhook with a send in flight is not claimed again", async () => {
  const s = await setup();
  const hook = await createHook(s.org.id, s.owner, "/ok");
  for (let n = 0; n < 3; n++) await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: { n } }, null);
  const first = await claimDue(db, 2, 20);
  assert.equal(first.length, 1);
  assert.deepEqual(first[0]?.payload, (await one<{ payload: unknown }>(db, "SELECT payload FROM webhook_deliveries WHERE webhook_id = $1 ORDER BY seq LIMIT 1", [hook.webhook.id]))?.payload);
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: { n: 3 } }, null);
  assert.deepEqual(await claimDue(db, 10, 20), []);
  assert.deepEqual(await claimDue(db, 10, 20, { webhookId: hook.webhook.id, seq: 0 }), []);
  const leases = await many<{ secs: number }>(
    db,
    `SELECT round(EXTRACT(EPOCH FROM locked_until - now()))::int AS secs FROM webhook_deliveries
      WHERE webhook_id = $1 AND locked_until IS NOT NULL ORDER BY seq`,
    [hook.webhook.id],
  );
  assert.deepEqual(leases.map((l) => l.secs), [20]);
});

test("a webhook's backlog never holds back another webhook's due delivery", async () => {
  const s = await setup();
  await createHook(s.org.id, s.owner, "/slowish-busy", ["order.paid"]);
  for (let n = 0; n < 12; n++) await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: { n } }, null);
  await createHook(s.org.id, s.owner, "/ok-quiet", ["event.cancelled"]);
  await enqueueWebhookEvent(db, s.org.id, "event.cancelled", { event: {} }, null);
  const worker = startDeliveryWorker(db, { ...opts(), concurrency: 2, pollMs: 20 });
  try {
    for (let i = 0; i < 100 && !received.some((r) => r.path === "/ok-quiet"); i++) await new Promise((r) => setTimeout(r, 20));
  } finally {
    await worker.stop();
  }
  const quiet = received.findIndex((r) => r.path === "/ok-quiet");
  assert.ok(quiet >= 0 && quiet <= 2, `the quiet webhook was reached after ${quiet} sends of the busy one`);
});

async function teamSetup() {
  const s = await setup();
  const users = { lead: await buildUser(db), otherLead: await buildUser(db), member: await buildUser(db), plain: await buildUser(db) };
  for (const u of Object.values(users)) await addMember(db, s.org.id, u.id, "staff");
  const toronto = await buildTeam(db, s.org.id, null, "Toronto");
  const music = await buildTeam(db, s.org.id, toronto, "Music");
  const sports = await buildTeam(db, s.org.id, toronto, "Sports");
  await addTeamMember(db, music, users.lead.id, "lead");
  await addTeamMember(db, sports, users.otherLead.id, "lead");
  await addTeamMember(db, music, users.member.id, "member");
  return {
    ...s,
    users,
    teams: { toronto, music, sports },
    lead: await issueToken(db, users.lead.id),
    otherLead: await issueToken(db, users.otherLead.id),
    member: await issueToken(db, users.member.id),
    plain: await issueToken(db, users.plain.id),
  };
}

const listIds = async (orgId: string, token: string) => {
  const res = await app.inject({ method: "GET", url: `/api/orgs/${orgId}/webhooks`, headers: auth(token) });
  assert.equal(res.statusCode, 200, res.body);
  return res.json<{ items: { id: string }[] }>().items.map((w) => w.id);
};

test("a lead creates, lists and deletes their own webhooks; the owner sees and deletes every webhook", async () => {
  const s = await teamSetup();
  const ownerHook = await createHook(s.org.id, s.owner, "/ok?owner");
  const leadHook = await createHook(s.org.id, s.lead, "/ok?lead");
  const otherHook = await createHook(s.org.id, s.otherLead, "/ok?other");
  assert.deepEqual(Object.keys(leadHook.webhook).sort(), ["created_at", "events", "id", "org_id", "url"]);
  const stored = await many<{ id: string; lead_user_id: string | null }>(db, "SELECT id, lead_user_id FROM webhooks WHERE org_id = $1 ORDER BY seq", [s.org.id]);
  assert.deepEqual(stored, [
    { id: ownerHook.webhook.id, lead_user_id: null },
    { id: leadHook.webhook.id, lead_user_id: s.users.lead.id },
    { id: otherHook.webhook.id, lead_user_id: s.users.otherLead.id },
  ]);

  assert.deepEqual(await listIds(s.org.id, s.lead), [leadHook.webhook.id]);
  assert.deepEqual(await listIds(s.org.id, s.otherLead), [otherHook.webhook.id]);
  assert.deepEqual(await listIds(s.org.id, s.owner), [ownerHook.webhook.id, leadHook.webhook.id, otherHook.webhook.id]);

  for (const hook of [ownerHook, otherHook]) {
    for (const [method, url] of [
      ["DELETE", `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}`],
      ["GET", `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}/deliveries`],
    ] as const) {
      const res = await app.inject({ method, url, headers: auth(s.lead) });
      assert.equal(res.statusCode, 404, `${method} ${url}`);
      assert.equal(res.json<{ error: { code: string } }>().error.code, "not_found");
    }
  }
  const own = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks/${leadHook.webhook.id}/deliveries`, headers: auth(s.lead) });
  assert.equal(own.statusCode, 200);
  const del = await app.inject({ method: "DELETE", url: `/api/orgs/${s.org.id}/webhooks/${leadHook.webhook.id}`, headers: auth(s.lead) });
  assert.equal(del.statusCode, 204);
  assert.deepEqual(await listIds(s.org.id, s.lead), []);
  const byOwner = await app.inject({ method: "DELETE", url: `/api/orgs/${s.org.id}/webhooks/${otherHook.webhook.id}`, headers: auth(s.owner) });
  assert.equal(byOwner.statusCode, 204);
  assert.deepEqual(await listIds(s.org.id, s.owner), [ownerHook.webhook.id]);
});

test("a lead's list cursor is bound to their own list", async () => {
  const s = await teamSetup();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await createHook(s.org.id, s.lead)).webhook.id);
  await createHook(s.org.id, s.owner);
  const first = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks?limit=2`, headers: auth(s.lead) });
  const p1 = first.json<{ items: { id: string }[]; next_cursor: string }>();
  assert.deepEqual(p1.items.map((w) => w.id), ids.slice(0, 2));
  const second = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks?limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`, headers: auth(s.lead) });
  assert.deepEqual(second.json<{ items: { id: string }[] }>().items.map((w) => w.id), ids.slice(2));
  const asOwner = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks?limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`, headers: auth(s.owner) });
  assert.equal(asOwner.statusCode, 400);
});

test("a team member and staff in no team get 403 on every webhook route, and 404 for an unknown webhook", async () => {
  const s = await teamSetup();
  const hook = await createHook(s.org.id, s.lead);
  const routes = [
    { method: "POST" as const, url: `/api/orgs/${s.org.id}/webhooks`, payload: { url: `http://127.0.0.1:${port}/ok`, events: ["order.paid"] } },
    { method: "GET" as const, url: `/api/orgs/${s.org.id}/webhooks` },
    { method: "DELETE" as const, url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}` },
    { method: "GET" as const, url: `/api/orgs/${s.org.id}/webhooks/${hook.webhook.id}/deliveries` },
  ];
  for (const token of [s.member, s.plain]) {
    for (const r of routes) {
      const res = await app.inject({ ...r, headers: auth(token) });
      assert.equal(res.statusCode, 403, `${r.method} ${r.url}`);
      assert.equal(res.json<{ error: { code: string } }>().error.code, "forbidden");
    }
    const ghost = await app.inject({ method: "DELETE", url: `/api/orgs/${s.org.id}/webhooks/${newId()}`, headers: auth(token) });
    assert.equal(ghost.statusCode, 404);
  }
  assert.equal((await many(db, "SELECT 1 FROM webhooks WHERE org_id = $1", [s.org.id])).length, 1);
});

test("an owner who also leads a team creates an org-wide webhook", async () => {
  const s = await teamSetup();
  const owner = await one<{ user_id: string }>(db, "SELECT user_id FROM memberships WHERE org_id = $1 AND role = 'owner'", [s.org.id]);
  await addTeamMember(db, s.teams.music, owner?.user_id ?? "", "lead");
  const hook = await createHook(s.org.id, s.owner);
  const row = await one<{ lead_user_id: string | null }>(db, "SELECT lead_user_id FROM webhooks WHERE id = $1", [hook.webhook.id]);
  assert.equal(row?.lead_user_id, null);
});

test("a lead's webhook receives only events they lead when the event fires; an owner's receives everything", async () => {
  const s = await teamSetup();
  const ownerHook = await createHook(s.org.id, s.owner, "/ok?owner");
  const leadHook = await createHook(s.org.id, s.lead, "/ok?lead");
  const music = await buildEvent(db, s.org.id);
  const sports = await buildEvent(db, s.org.id);
  const toronto = await buildEvent(db, s.org.id);
  const none = await buildEvent(db, s.org.id);
  await setEventTeam(db, music.id, s.teams.music.id);
  await setEventTeam(db, sports.id, s.teams.sports.id);
  await setEventTeam(db, toronto.id, s.teams.toronto.id);
  for (const e of [music, sports, toronto, none]) await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: { event_id: e.id } }, e.id);
  await deliverDue(db, opts());
  const sentTo = (path: string) => received.filter((r) => r.path === path).map((r) => (JSON.parse(r.body) as { data: { order: { event_id: string } } }).data.order.event_id);
  assert.deepEqual(sentTo("/ok?lead"), [music.id]);
  assert.deepEqual(new Set(sentTo("/ok?owner")), new Set([music.id, sports.id, toronto.id, none.id]));

  received.length = 0;
  await db.query("DELETE FROM team_memberships WHERE user_id = $1", [s.users.lead.id]);
  assert.deepEqual(await listIds(s.org.id, s.owner), [ownerHook.webhook.id, leadHook.webhook.id]);
  const former = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/webhooks`, headers: auth(s.lead) });
  assert.equal(former.statusCode, 403);
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: { event_id: music.id } }, music.id);
  await deliverDue(db, opts());
  assert.deepEqual(sentTo("/ok?lead"), []);
  assert.deepEqual(sentTo("/ok?owner"), [music.id]);

  received.length = 0;
  await addTeamMember(db, s.teams.toronto, s.users.lead.id, "lead");
  await enqueueWebhookEvent(db, s.org.id, "order.paid", { order: { event_id: sports.id } }, sports.id);
  await deliverDue(db, opts());
  assert.deepEqual(sentTo("/ok?lead"), [sports.id]);
  assert.deepEqual(await listIds(s.org.id, s.lead), [leadHook.webhook.id]);
});
