import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { isDelivered, postPinned } from "../../../src/modules/webhooks/send.ts";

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

type RawReply = (socket: net.Socket) => void;

async function rawPost(reply: RawReply, timeoutMs: number): Promise<{ status: number | null; ms: number }> {
  const sockets = new Set<net.Socket>();
  const raw = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.once("data", () => reply(socket));
  });
  await new Promise<void>((r) => raw.listen(0, "127.0.0.1", r));
  const rawPort = (raw.address() as AddressInfo).port;
  const started = Date.now();
  try {
    const status = await postPinned({ url: new URL(`http://receiver.test:${rawPort}/hook`), address: loopback, headers: {}, body: "{}", timeoutMs });
    return { status, ms: Date.now() - started };
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => raw.close(() => r()));
  }
}

test("2xx headers sent at once with a body that stalls past the timeout is no response", async () => {
  const { status, ms } = await rawPost((s) => s.write("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nab"), 400);
  assert.equal(status, null);
  assert.ok(ms >= 350 && ms < 1500, `settled after ${ms} ms`);
});

test("2xx headers with a chunked body that never ends is no response", async () => {
  const { status } = await rawPost((s) => s.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n"), 400);
  assert.equal(status, null);
});

test("a connection held open with no bytes is no response at the timeout", async () => {
  const { status, ms } = await rawPost(() => undefined, 400);
  assert.equal(status, null);
  assert.ok(ms >= 350 && ms < 1500, `settled after ${ms} ms`);
});

test("an informational 1xx followed by nothing is no response", async () => {
  const { status } = await rawPost((s) => s.write("HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\n"), 400);
  assert.equal(status, null);
});

test("a 101 upgrade is no response, settled without waiting for the timeout", async () => {
  const { status, ms } = await rawPost((s) => s.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"), 3000);
  assert.equal(status, null);
  assert.ok(ms < 1500, `settled after ${ms} ms`);
});

test("a body that completes inside the timeout gives the status", async () => {
  const { status } = await rawPost((s) => {
    s.write("HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nab");
    setTimeout(() => s.write("cd"), 100);
  }, 2000);
  assert.equal(status, 200);
});

test("a connection closed mid-body is no response", async () => {
  const { status } = await rawPost((s) => s.end("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nab"), 2000);
  assert.equal(status, null);
});

for (const code of [301, 302, 303, 304, 307, 308]) {
  test(`a ${code} redirect is returned as its status, never followed`, async () => {
    const { status } = await rawPost((s) => s.end(`HTTP/1.1 ${code} Moved\r\nLocation: http://127.0.0.1:1/\r\nContent-Length: 0\r\n\r\n`), 2000);
    assert.equal(status, code);
  });
}

test("only a complete 2xx response is a delivery: 1xx, 3xx, 4xx, 5xx and no response are failures", () => {
  for (const ok of [200, 201, 202, 204, 299]) assert.equal(isDelivered(ok), true, String(ok));
  for (const bad of [null, 100, 101, 103, 199, 300, 301, 302, 304, 307, 308, 400, 404, 410, 429, 500, 503, 599]) assert.equal(isDelivered(bad), false, String(bad));
});
