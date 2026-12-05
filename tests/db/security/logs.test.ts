import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { startLoggedServer, type LoggedServer } from "./server.ts";

const PAID_CARD = "4242424242424242";
const DECLINED_CARD = "4000000000000002";
const INVALID_CARD = "4111111111111111";
const DELIVERY_TIMEOUT_MS = 15_000;

const tag = randomBytes(6).toString("hex");
const password = `Pw-${tag}-correct-staple`;
const wrongPassword = `Pw-${tag}-wrong-staple`;
const malformedPassword = `Pw-${tag}-malformed-body`;
const errorPassword = `Pw-${tag}-error-handler`;
const email = `logsafety-${tag}@example.test`;

interface Delivery {
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface Reply {
  status: number;
  body: unknown;
}

const deliveries: Delivery[] = [];
const receiver = http.createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c: string) => (body += c));
  req.on("end", () => {
    deliveries.push({ headers: req.headers, body });
    res.writeHead(200).end("ok");
  });
});

const secrets = {
  tokens: [] as string[],
  webhookSecret: "",
};
let server: LoggedServer;
let logs = "";

async function call(method: string, path: string, opts: { token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let payload: string | undefined;
  if (opts.raw !== undefined) payload = opts.raw;
  else if (opts.body !== undefined) payload = JSON.stringify(opts.body);
  if (payload !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${server.baseUrl}${path}`, { method, headers, ...(payload === undefined ? {} : { body: payload }) });
  const text = await res.text();
  return { status: res.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
}

function field<T>(reply: Reply, ...path: string[]): T {
  let v: unknown = reply.body;
  for (const k of path) v = (v as Record<string, unknown> | null)?.[k];
  if (v === undefined) throw new Error(`response has no ${path.join(".")}: ${JSON.stringify(reply.body)}`);
  return v as T;
}

function expectStatus(reply: Reply, status: number, step: string): Reply {
  assert.equal(reply.status, status, `${step}: ${JSON.stringify(reply.body)}`);
  return reply;
}

async function waitForDelivery(): Promise<Delivery> {
  const deadline = Date.now() + DELIVERY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const d = deliveries[0];
    if (d) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no webhook delivery within ${DELIVERY_TIMEOUT_MS} ms`);
}

async function runFlow(): Promise<void> {
  const registered = expectStatus(await call("POST", "/api/auth/register", { body: { email, password, name: "Log Safety" } }), 201, "register");
  secrets.tokens.push(field<string>(registered, "token"));

  expectStatus(await call("POST", "/api/auth/login", { body: { email, password: wrongPassword } }), 401, "login with a wrong password");
  const loggedIn = expectStatus(await call("POST", "/api/auth/login", { body: { email, password } }), 200, "login");
  const token = field<string>(loggedIn, "token");
  secrets.tokens.push(token);

  expectStatus(await call("GET", "/api/me", { token }), 200, "authenticated route");

  const org = expectStatus(await call("POST", "/api/orgs", { token, body: { name: "Log Safety Org", slug: `logs-${tag}` } }), 201, "create org");
  const orgId = field<string>(org, "org", "id");
  const event = expectStatus(
    await call("POST", `/api/orgs/${orgId}/events`, {
      token,
      body: { title: "Log Safety Night", description: "", timezone: "UTC", starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T23:00" },
    }),
    201,
    "create event",
  );
  const eventId = field<string>(event, "event", "id");
  const tt = expectStatus(
    await call("POST", `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body: { name: "General", price_cents: 2500, quantity: 10 } }),
    201,
    "create ticket type",
  );
  const ttId = field<string>(tt, "ticket_type", "id");
  expectStatus(await call("POST", `/api/orgs/${orgId}/events/${eventId}/publish`, { token }), 200, "publish event");

  const { port } = receiver.address() as AddressInfo;
  const hook = expectStatus(
    await call("POST", `/api/orgs/${orgId}/webhooks`, { token, body: { url: `http://127.0.0.1:${port}/hook`, events: ["order.paid"] } }),
    201,
    "create webhook",
  );
  secrets.webhookSecret = field<string>(hook, "secret");

  const order = (key: string) =>
    call("POST", `/api/events/${eventId}/orders`, { token, headers: { "idempotency-key": key }, body: { items: [{ ticket_type_id: ttId, quantity: 1 }] } });
  const paid = field<string>(expectStatus(await order(randomUUID()), 201, "create first order"), "order", "id");
  expectStatus(await call("POST", `/api/orders/${paid}/pay`, { token, body: { card_number: PAID_CARD } }), 200, "pay with the good card");
  const declined = field<string>(expectStatus(await order(randomUUID()), 201, "create second order"), "order", "id");
  expectStatus(await call("POST", `/api/orders/${declined}/pay`, { token, body: { card_number: DECLINED_CARD } }), 402, "pay with the declined card");
  expectStatus(await call("POST", `/api/orders/${declined}/pay`, { token, body: { card_number: INVALID_CARD } }), 400, "pay with an invalid card");

  const delivery = await waitForDelivery();
  const timestamp = String(delivery.headers["x-gatehouse-timestamp"]);
  const expected = createHmac("sha256", secrets.webhookSecret).update(`${timestamp}.${delivery.body}`).digest("hex");
  assert.equal(delivery.headers["x-gatehouse-signature"], `sha256=${expected}`, "the worker signed the delivery with the webhook secret");

  expectStatus(
    await call("POST", "/api/auth/login", { raw: `{"email":"${email}","password":"${malformedPassword}"` }),
    400,
    "malformed JSON body carrying a password",
  );
  const errorLogged = await call("POST", "/api/auth/login", { body: { email: `${randomBytes(6_000).toString("hex")}@example.test`, password: errorPassword } });
  assert.ok(errorLogged.status >= 400, `oversized login email: ${errorLogged.status}`);

  expectStatus(await call("POST", "/api/auth/logout", { token }), 204, "logout");
  expectStatus(await call("GET", "/api/me", { token }), 401, "revoked token");
}

before(async () => {
  receiver.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => receiver.once("listening", resolve));
  server = await startLoggedServer({ WEBHOOK_ALLOWED_HOSTS: "127.0.0.1", WEBHOOK_RETRY_BASE_SECONDS: "1" });
  try {
    await runFlow();
  } finally {
    logs = await server.stop();
  }
});

after(async () => {
  await server.stop();
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
});

function assertAbsent(secret: string, what: string): void {
  assert.ok(secret.length >= 16, `${what} was captured from the flow`);
  const at = logs.indexOf(secret);
  if (at === -1) return;
  const line = logs.slice(logs.lastIndexOf("\n", at) + 1, logs.indexOf("\n", at) === -1 ? undefined : logs.indexOf("\n", at));
  assert.fail(`${what} appears in the app's logs:\n${line.slice(0, 2000)}`);
}

test("the app's log output was captured and is not empty", () => {
  assert.ok(logs.trim().length > 0, "captured log output is empty");
  assert.ok(logs.includes("/api/auth/login"), "request logs for the flow were captured");
});

test("no password appears in the logs (good, wrong, in a malformed body, in a request that reaches the error handler)", () => {
  assertAbsent(password, "the account password");
  assertAbsent(wrongPassword, "the wrong login password");
  assertAbsent(malformedPassword, "the password in a malformed JSON body");
  assertAbsent(errorPassword, "the password in a request that reaches the error handler");
});

test("no bearer token appears in the logs", () => {
  assert.equal(secrets.tokens.length, 2);
  for (const [i, token] of secrets.tokens.entries()) assertAbsent(token, `bearer token ${i + 1}`);
});

test("no full card number appears in the logs (paid, declined, invalid)", () => {
  assertAbsent(PAID_CARD, "the paid card number");
  assertAbsent(DECLINED_CARD, "the declined card number");
  assertAbsent(INVALID_CARD, "the invalid card number");
});

test("the webhook secret does not appear in the logs", () => {
  assertAbsent(secrets.webhookSecret, "the webhook secret");
});
