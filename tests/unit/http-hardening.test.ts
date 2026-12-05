import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.ts";
import { loadConfig } from "../../src/shared/config.ts";
import { createPool } from "../../src/shared/db.ts";

const db = createPool("postgres://nobody@127.0.0.1:9/none");
const config = { ...loadConfig(), logLevel: "silent" };
let app: FastifyInstance;
let port = 0;

before(async () => {
  app = await buildApp({ db, config }, []);
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
});
after(async () => {
  await app.close();
  await db.end();
});

function rawRequest(bytes: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let data = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk: string) => (data += chunk));
    socket.on("error", reject);
    socket.on("close", () => {
      const [head = "", body = ""] = data.split("\r\n\r\n");
      resolve({ status: Number(head.split(" ")[1]), body });
    });
    socket.end(bytes);
  });
}

test("every response carries nosniff, a same-origin resource policy, no-store and a deny-all CSP", async () => {
  for (const [method, url] of [
    ["GET", "/api/health"],
    ["GET", "/api/nope"],
    ["GET", "/api/me"],
  ] as const) {
    const res = await app.inject({ method, url });
    assert.equal(res.headers["x-content-type-options"], "nosniff", `${method} ${url}`);
    assert.equal(res.headers["cross-origin-resource-policy"], "same-origin", `${method} ${url}`);
    assert.equal(res.headers["cache-control"], "no-store", `${method} ${url}`);
    assert.equal(res.headers["content-security-policy"], "default-src 'none'; frame-ancestors 'none'", `${method} ${url}`);
  }
});

test("a request whose headers are too large gets 413 in the error format", async () => {
  const res = await rawRequest(`GET /api/health HTTP/1.1\r\nHost: x\r\nX-Big: ${"a".repeat(20_000)}\r\nConnection: close\r\n\r\n`);
  assert.equal(res.status, 413);
  assert.deepEqual(JSON.parse(res.body), { error: { code: "payload_too_large", message: "Request headers too large" } });
});

test("a malformed HTTP request gets 400 in the error format", async () => {
  const res = await rawRequest("GET /api/health HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n");
  assert.equal(res.status, 400);
  assert.deepEqual(JSON.parse(res.body), { error: { code: "validation_error", message: "Malformed request" } });
});

test("a request body that trickles in is cut off: the server has a request timeout", () => {
  assert.ok(app.server.requestTimeout > 0 && app.server.requestTimeout <= 60_000, `requestTimeout is ${app.server.requestTimeout}`);
});
