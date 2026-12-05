import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { world } from "./lib/fixtures.ts";
import type { Webhook } from "./lib/fixtures.ts";
import { createHook, hookReq, hooked, paidFor, waitAt, waitDeliveries } from "./lib/hooks.ts";
import { ALLOWED_HOSTS, WEBHOOKS_SKIP } from "./lib/webhooks.ts";

const NO_ALLOWED = ALLOWED_HOSTS.length ? false : "needs a stack and suite started with WEBHOOK_ALLOWED_HOSTS set (for example host.docker.internal)";

async function rejects(urls: string[]): Promise<void> {
  const w = await world();
  for (const url of urls) {
    if (ALLOWED_HOSTS.some((h) => new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase() === h.toLowerCase())) continue;
    expectError(await hookReq(w.owner.token, w.org.id, url, ["order.paid"]), 400, "validation_error");
  }
  const list = expectOk(await api<Page<Webhook>>("GET", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token }));
  assert.deepEqual(list.items, [], "a rejected URL was stored");
}

describe("webhook URL rules at registration", () => {
  test("C-525 only http and https URLs are accepted", async () => {
    await rejects([
      "ftp://93.184.215.14/hook",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "gopher://93.184.215.14:70/_x",
      "ws://93.184.215.14/hook",
      "data:text/plain,hi",
      "mailto:ops@example.com",
    ]);
    const w = await world();
    expectOk(await hookReq(w.owner.token, w.org.id, "http://93.184.215.14/hook", ["order.paid"]), 201);
    expectOk(await hookReq(w.owner.token, w.org.id, "https://93.184.215.14/hook", ["order.paid"]), 201);
  });

  test("C-525 a non-http scheme is rejected even for an allowed host", { skip: NO_ALLOWED }, async () => {
    const w = await world();
    for (const h of ALLOWED_HOSTS) {
      expectError(await hookReq(w.owner.token, w.org.id, `ftp://${h}/hook`, ["order.paid"]), 400, "validation_error");
      expectError(await hookReq(w.owner.token, w.org.id, `file://${h}/etc/passwd`, ["order.paid"]), 400, "validation_error");
    }
  });

  test("C-526 C-530 loopback addresses are rejected with 400 when registering", async () => {
    await rejects([
      "http://127.0.0.1/hook",
      "http://127.0.0.1:8080/api/health",
      "https://127.1.2.3/hook",
      "http://[::1]/hook",
      "http://[::ffff:127.0.0.1]/hook",
      "http://2130706433/hook",
      "http://0x7f000001/hook",
      "http://127.000.000.001/hook",
    ]);
  });

  test("C-526 C-530 a hostname that resolves to loopback is rejected, not just a literal address", async () => {
    await rejects(["http://localtest.me/hook", "http://127.0.0.1.nip.io/hook", "http://localhost/hook"]);
  });

  test("C-527 C-530 private addresses are rejected with 400 when registering", async () => {
    await rejects([
      "http://10.0.0.1/hook",
      "http://10.255.255.254/hook",
      "http://172.16.0.1/hook",
      "http://172.31.255.254/hook",
      "http://192.168.0.1/hook",
      "https://192.168.255.254:8443/hook",
      "http://[fc00::1]/hook",
      "http://[fd12:3456::1]/hook",
      "http://10.0.0.1.nip.io/hook",
    ]);
  });

  test("C-527 C-530 addresses just outside the private ranges are accepted", async () => {
    const w = await world();
    for (const url of ["http://172.15.255.254/hook", "http://172.32.0.1/hook", "http://11.0.0.1/hook", "http://192.169.0.1/hook"]) {
      expectOk(await hookReq(w.owner.token, w.org.id, url, ["order.paid"]), 201);
    }
  });

  test("C-528 C-530 link-local addresses are rejected with 400 when registering", async () => {
    await rejects(["http://169.254.1.1/hook", "http://169.254.0.1/hook", "http://169.254.255.254/hook", "http://[fe80::1]/hook"]);
  });

  test("C-529 C-530 cloud metadata addresses are rejected with 400 when registering", async () => {
    await rejects([
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.169.254:80/computeMetadata/v1/",
      "http://[fd00:ec2::254]/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://169.254.169.254.nip.io/latest/meta-data/",
    ]);
  });

  test("C-530 C-495 a host that does not resolve is accepted at registration and every attempt to it records status_code null", async () => {
    const w = await world();
    const { webhook } = await createHook(w.owner.token, w.org.id, "http://does-not-exist-gatehouse.invalid/hook", ["order.paid"]);
    expectOk(await hookReq(w.owner.token, w.org.id, "https://no-such-host-gatehouse.invalid:8443/x", ["order.paid"]), 201);
    await paidFor(w);
    const items = await waitDeliveries(w.owner.token, w.org.id, webhook.id, "an attempt to a host that does not resolve", (d) => d.length >= 1);
    for (const d of items) assert.equal(d.status_code, null, `an attempt to an unresolvable host has a status: ${JSON.stringify(d)}`);
  });
});

describe("allowed hosts", () => {
  test("C-032 C-034 C-532 every host listed in WEBHOOK_ALLOWED_HOSTS is exempt from the private-address block", { skip: NO_ALLOWED }, async () => {
    const w = await world();
    for (const h of ALLOWED_HOSTS) {
      const body = expectOk(await hookReq(w.owner.token, w.org.id, `http://${h}:9/hook`, ["order.paid"]), 201);
      assert.equal(new URL(body.webhook.url).hostname.toLowerCase(), h.toLowerCase());
    }
  });

  test("C-534 an allowed host matches ignoring case", { skip: NO_ALLOWED }, async () => {
    const w = await world();
    for (const h of ALLOWED_HOSTS) {
      expectOk(await hookReq(w.owner.token, w.org.id, `http://${h.toUpperCase()}:9/hook`, ["order.paid"]), 201);
      const mixed = [...h].map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join("");
      expectOk(await hookReq(w.owner.token, w.org.id, `https://${mixed}:9/hook`, ["order.paid"]), 201);
    }
  });

  test("C-533 an allowed host matches exactly: a longer name containing it that resolves to loopback is rejected", { skip: NO_ALLOWED }, async () => {
    const w = await world();
    for (const h of ALLOWED_HOSTS) {
      for (const near of [`x${h}.127.0.0.1.nip.io`, `${h}.127.0.0.1.nip.io`, `${h}x.127.0.0.1.nip.io`, `evil-${h}.127.0.0.1.nip.io`]) {
        expectError(await hookReq(w.owner.token, w.org.id, `http://${near}:9/hook`, ["order.paid"]), 400, "validation_error");
      }
    }
  });

  test("C-531 C-532 an allowed host receives deliveries while blocked hosts were refused at registration", { skip: WEBHOOKS_SKIP }, async () => {
    const h = await hooked(["order.paid"]);
    try {
      expectError(await hookReq(h.w.owner.token, h.w.org.id, "http://127.0.0.1.nip.io:9/hook", ["order.paid"]), 400, "validation_error");
      await paidFor(h.w);
      const got = await waitAt(h.rx, h.path, 1, "order.paid");
      assert.equal(got.length, 1);
    } finally {
      await h.rx.close();
    }
  });
});
