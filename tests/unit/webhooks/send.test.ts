import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { postPinned } from "../../../src/modules/webhooks/send.ts";

interface Seen {
  method: string;
  url: string;
  host: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const seen: Seen[] = [];
let port = 0;
const server = http.createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c: string) => (body += c));
  req.on("end", () => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", host: req.headers.host ?? "", headers: req.headers, body });
    if (req.url?.startsWith("/ok")) return res.writeHead(204).end();
    if (req.url === "/fail") return res.writeHead(500).end("no");
    if (req.url === "/redirect") return res.writeHead(302, { location: "/ok" }).end();
    if (req.url === "/slow") return setTimeout(() => res.writeHead(200).end(), 1500);
    res.writeHead(200).end("fine");
  });
});

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const loopback = { address: "127.0.0.1", family: 4 as const };
const post = (path: string, timeoutMs = 2000, host = "receiver.test") =>
  postPinned({ url: new URL(`http://${host}:${port}${path}`), address: loopback, headers: { "X-Test": "1" }, body: '{"a":1}', timeoutMs });

test("posts the exact body as JSON to the pinned address, with the URL's host header", async () => {
  seen.length = 0;
  assert.equal(await post("/ok?x=1"), 204);
  const s = seen[0];
  assert.ok(s);
  assert.equal(s.method, "POST");
  assert.equal(s.url, "/ok?x=1");
  assert.equal(s.host, `receiver.test:${port}`);
  assert.equal(s.body, '{"a":1}');
  assert.equal(s.headers["content-type"], "application/json");
  assert.equal(s.headers["x-test"], "1");
});

test("a non-2xx response is returned as its status", async () => {
  assert.equal(await post("/fail"), 500);
});

test("a redirect is returned as its status and never followed", async () => {
  seen.length = 0;
  assert.equal(await post("/redirect"), 302);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(
    seen.map((s) => s.url),
    ["/redirect"],
  );
});

test("no response within the timeout gives null", async () => {
  const started = Date.now();
  assert.equal(await post("/slow", 300), null);
  assert.ok(Date.now() - started < 1200);
});

test("a refused connection gives null", async () => {
  const closed = http.createServer();
  await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
  const closedPort = (closed.address() as AddressInfo).port;
  await new Promise<void>((r) => closed.close(() => r()));
  const status = await postPinned({ url: new URL(`http://receiver.test:${closedPort}/`), address: loopback, headers: {}, body: "{}", timeoutMs: 1000 });
  assert.equal(status, null);
});

test("the hostname is never looked up again: an unresolvable name still reaches the pinned address", async () => {
  assert.equal(await post("/ok", 2000, "does-not-exist.invalid"), 204);
});
