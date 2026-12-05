import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptableAtRegistration, checkTarget, parseWebhookUrl, type Resolver } from "../../../src/modules/webhooks/target.ts";

const table: Record<string, { address: string; family: 4 | 6 }[]> = {
  "public.test": [{ address: "93.184.216.34", family: 4 }],
  "dual.test": [
    { address: "2606:4700::1", family: 6 },
    { address: "93.184.216.35", family: 4 },
  ],
  "mixed.test": [
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.5", family: 4 },
  ],
  "internal.test": [{ address: "10.0.0.5", family: 4 }],
  "metadata.test": [{ address: "169.254.169.254", family: 4 }],
  "receiver.test": [{ address: "172.17.0.1", family: 4 }],
};

const fake: Resolver = (host) => {
  const found = table[host] ?? (/^[\d.]+$/.test(host) || host.includes(":") ? [{ address: host, family: host.includes(":") ? 6 : 4 }] : undefined);
  return found ? Promise.resolve(found as { address: string; family: 4 | 6 }[]) : Promise.reject(new Error("ENOTFOUND"));
};

const none = new Set<string>();

async function check(raw: string, allowed: ReadonlySet<string> = none) {
  const url = parseWebhookUrl(raw);
  assert.ok(url, `${raw} does not parse`);
  return checkTarget(url, allowed, fake);
}

test("only absolute http and https URLs without credentials parse", () => {
  assert.ok(parseWebhookUrl("http://public.test/hook"));
  assert.ok(parseWebhookUrl("https://public.test:8443/hook?x=1"));
  for (const bad of ["ftp://public.test/", "file:///etc/passwd", "gopher://x/", "javascript:alert(1)", "/relative", "public.test/hook", "", "http://user:pw@public.test/", "http://user@public.test/", "data:text/plain,hi"]) {
    assert.equal(parseWebhookUrl(bad), null, bad);
  }
  assert.equal(parseWebhookUrl(`http://public.test/${"a".repeat(3000)}`), null);
});

test("a public host is accepted and pinned to the checked address", async () => {
  const r = await check("https://public.test/hook");
  assert.deepEqual(r, { ok: true, address: { address: "93.184.216.34", family: 4 } });
});

test("IPv4 is preferred when a host has both families", async () => {
  const r = await check("https://dual.test/hook");
  assert.equal(r.ok && r.address.address, "93.184.216.35");
});

test("a host is refused when any resolved address is blocked", async () => {
  assert.equal((await check("https://mixed.test/")).ok, false);
  assert.equal((await check("https://internal.test/")).ok, false);
  assert.equal((await check("http://metadata.test/latest/meta-data")).ok, false);
});

test("loopback, private, link-local and metadata literals are refused, in every spelling the URL parser accepts", async () => {
  for (const raw of [
    "http://127.0.0.1/",
    "http://127.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://0.0.0.0/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://10.1.2.3/",
    "http://192.168.0.10:8080/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[fe80::1]/",
    "http://[fd00:ec2::254]/",
    "http://100.64.1.1/",
  ]) {
    assert.equal((await check(raw)).ok, false, raw);
  }
});

test("a host that does not resolve is reported unresolved: not deliverable, but acceptable at registration", async () => {
  const r = await check("https://nowhere.test/");
  assert.deepEqual(r, { ok: false, reason: "unresolved" });
  assert.equal(acceptableAtRegistration(r), true);
  const empty = await checkTarget(new URL("https://empty.test/"), none, () => Promise.resolve([]));
  assert.deepEqual(empty, { ok: false, reason: "unresolved" });
});

test("a blocked host is never acceptable at registration", async () => {
  for (const raw of ["https://internal.test/", "https://mixed.test/", "http://127.0.0.1/"]) {
    const r = await check(raw);
    assert.deepEqual(r, { ok: false, reason: "blocked" }, raw);
    assert.equal(acceptableAtRegistration(r), false, raw);
  }
});

test("an unresolvable host whose name says it is internal is blocked, unless it is allowed", async () => {
  for (const raw of ["http://metadata.google.internal/computeMetadata/v1/", "http://127.0.0.1.nip.io/", "http://169.254.169.254.nip.io/latest/", "http://localtest.me/"]) {
    assert.deepEqual(await check(raw), { ok: false, reason: "blocked" }, raw);
  }
  assert.deepEqual(await check("http://metadata.google.internal/", new Set(["metadata.google.internal"])), { ok: false, reason: "unresolved" });
});

test("a name is judged by its resolved addresses when it resolves", async () => {
  const resolvesPublic: Resolver = () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
  const r = await checkTarget(new URL("http://10.0.0.1.example.test/"), none, resolvesPublic);
  assert.deepEqual(r, { ok: true, address: { address: "93.184.216.34", family: 4 } });
});

test("an allowed hostname skips the address block, matched exactly and ignoring case", async () => {
  const allowed = new Set(["receiver.test"]);
  assert.equal((await check("http://receiver.test:9000/hook")).ok, false);
  assert.equal((await check("http://receiver.test:9000/hook", allowed)).ok, true);
  assert.equal((await check("http://RECEIVER.Test:9000/hook", allowed)).ok, true);
  assert.equal((await check("http://sub.receiver.test/hook", allowed)).ok, false);
  assert.equal((await check("http://internal.test/hook", allowed)).ok, false);
});

test("an unresolvable lookalike of an allowed host is blocked; a resolving one is judged by its addresses", async () => {
  const allowed = new Set(["host.docker.internal", "receiver.test"]);
  for (const near of ["xhost.docker.internal", "host.docker.internal.evil.invalid", "host.docker.internalx", "evil-host.docker.internal.invalid", "receiver.test.evil.invalid", "RECEIVER.TEST.x.invalid"]) {
    assert.deepEqual(await check(`http://${near}:9/hook`, allowed), { ok: false, reason: "blocked" }, near);
  }
  assert.deepEqual(await check("http://unrelated.invalid/hook", allowed), { ok: false, reason: "unresolved" });
  const resolvesPublic: Resolver = () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
  assert.equal((await checkTarget(new URL("http://receiver.test.example.com/"), allowed, resolvesPublic)).ok, true);
});

test("a host with an empty label does not parse; one trailing dot is still a valid name (T5)", () => {
  for (const bad of ["http://localhost../", "http://localhost.../x", "http://a..b/", "http://.localhost/", "http://example.com../hook", "https://.../"]) {
    assert.equal(parseWebhookUrl(bad), null, bad);
  }
  assert.ok(parseWebhookUrl("http://public.test./hook"));
});

test("a name with several trailing dots never reaches the resolver as unresolvable (T5)", async () => {
  assert.deepEqual(await checkTarget(new URL("http://localhost../"), none, fake), { ok: false, reason: "blocked" });
});

test("documentation, benchmarking, shared and reserved literals are refused at registration and delivery (T5)", async () => {
  for (const raw of ["http://192.0.2.1/", "http://198.51.100.7/", "http://203.0.113.10/", "http://198.18.0.1/", "http://100.64.0.1/", "http://240.0.0.1/", "http://[2001:db8::1]/", "http://[::ffff:203.0.113.10]/"]) {
    const r = await check(raw);
    assert.deepEqual(r, { ok: false, reason: "blocked" }, raw);
    assert.equal(acceptableAtRegistration(r), false, raw);
  }
});
