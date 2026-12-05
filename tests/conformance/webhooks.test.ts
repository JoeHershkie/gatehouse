import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk, expectStatus } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { register, world } from "./lib/fixtures.ts";
import type { Webhook } from "./lib/fixtures.ts";
import { EVENT_TYPES, createHook, deliveries, hookReq, hooked, paidFor, quiet, waitAt } from "./lib/hooks.ts";
import { RECEIVER_HOST, WEBHOOKS_SKIP } from "./lib/webhooks.ts";

const GHOST = "00000000-0000-4000-8000-000000000000";
const PUBLIC_URL = "https://93.184.215.14/hooks/gatehouse";

describe("webhook routes", () => {
  test("C-484 C-115 creating a webhook returns 201 {webhook, secret} with the org, url and event types", async () => {
    const w = await world();
    const res = await hookReq(w.owner.token, w.org.id, PUBLIC_URL, ["order.paid", "event.cancelled"]);
    const body = expectOk(res, 201);
    assert.equal(typeof body.secret, "string");
    assert.ok(body.secret.length >= 16, "the secret is long enough to sign with");
    assert.equal(typeof body.webhook.id, "string");
    assert.equal(body.webhook.org_id, w.org.id);
    assert.equal(body.webhook.url, PUBLIC_URL);
    assert.deepEqual([...body.webhook.events].sort(), ["event.cancelled", "order.paid"]);
    expectIso(body.webhook.created_at, "webhook.created_at");
  });

  test("C-484 every one of the five event types can be subscribed to", async () => {
    const w = await world();
    for (const t of EVENT_TYPES) {
      const body = expectOk(await hookReq(w.owner.token, w.org.id, PUBLIC_URL, [t]), 201);
      assert.deepEqual(body.webhook.events, [t]);
    }
    const all = expectOk(await hookReq(w.owner.token, w.org.id, PUBLIC_URL, EVENT_TYPES), 201);
    assert.deepEqual([...all.webhook.events].sort(), [...EVENT_TYPES].sort());
  });

  test("C-486 the secret is shown only in the create response", async () => {
    const w = await world();
    const { webhook, secret } = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    assert.ok(!("secret" in (webhook as unknown as Record<string, unknown>)), "the webhook object itself carries no secret");
    const list = await api("GET", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token });
    expectStatus(list, 200);
    assert.ok(!list.text.includes(secret), "the list repeats the secret");
    const dels = await api("GET", `/api/orgs/${w.org.id}/webhooks/${webhook.id}/deliveries`, { token: w.owner.token });
    expectStatus(dels, 200);
    assert.ok(!dels.text.includes(secret), "the deliveries list repeats the secret");
  });

  test("C-486 two webhooks get different secrets", async () => {
    const w = await world();
    const a = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    const b = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    assert.notEqual(a.secret, b.secret);
  });

  test("C-488 C-489 the webhook list is paginated, oldest first, without secrets", async () => {
    const w = await world();
    const made = [];
    for (let i = 0; i < 3; i++) made.push(await createHook(w.owner.token, w.org.id, `${PUBLIC_URL}/${i}`, ["order.paid"]));
    const p1 = expectOk(await api<Page<Webhook>>("GET", `/api/orgs/${w.org.id}/webhooks?limit=2`, { token: w.owner.token }));
    assert.equal(p1.items.length, 2);
    assert.equal(typeof p1.next_cursor, "string");
    const p2 = expectOk(
      await api<Page<Webhook>>("GET", `/api/orgs/${w.org.id}/webhooks?limit=2&cursor=${encodeURIComponent(p1.next_cursor ?? "")}`, { token: w.owner.token }),
    );
    assert.equal(p2.items.length, 1);
    assert.equal(p2.next_cursor, null);
    const items = [...p1.items, ...p2.items];
    assert.deepEqual(items.map((h) => h.id), made.map((m) => m.webhook.id));
    for (const h of items) {
      assert.ok(!("secret" in (h as unknown as Record<string, unknown>)), "list items carry no secret");
      assert.equal(h.url.startsWith(PUBLIC_URL), true);
      assert.deepEqual(h.events, ["order.paid"]);
    }
    const text = JSON.stringify(items);
    for (const m of made) assert.ok(!text.includes(m.secret));
  });

  test("C-488 the webhook list shows only this org's webhooks", async () => {
    const a = await world();
    const b = await world();
    const ha = await createHook(a.owner.token, a.org.id, PUBLIC_URL);
    await createHook(b.owner.token, b.org.id, PUBLIC_URL);
    const list = expectOk(await api<Page<Webhook>>("GET", `/api/orgs/${a.org.id}/webhooks`, { token: a.owner.token }));
    assert.deepEqual(list.items.map((h) => h.id), [ha.webhook.id]);
  });

  test("C-491 deleting a webhook returns 204 and removes it from the list", async () => {
    const w = await world();
    const keep = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    const gone = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    const del = await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${gone.webhook.id}`, { token: w.owner.token });
    expectStatus(del, 204);
    assert.equal(del.text, "");
    const list = expectOk(await api<Page<Webhook>>("GET", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token }));
    assert.deepEqual(list.items.map((h) => h.id), [keep.webhook.id]);
    expectError(await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${gone.webhook.id}`, { token: w.owner.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/webhooks/${gone.webhook.id}/deliveries`, { token: w.owner.token }), 404, "not_found");
  });

  test("C-491 a deleted webhook receives no further deliveries", { skip: WEBHOOKS_SKIP }, async () => {
    const h = await hooked(["order.paid"]);
    try {
      expectStatus(await api("DELETE", `/api/orgs/${h.w.org.id}/webhooks/${h.hook.id}`, { token: h.w.owner.token }), 204);
      await paidFor(h.w);
      await quiet(4000);
      assert.equal(h.rx.received.filter((d) => d.path === h.path).length, 0, "a deleted webhook was called");
    } finally {
      await h.rx.close();
    }
  });

  test("C-491 deleting an unknown webhook is 404", async () => {
    const w = await world();
    expectError(await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${GHOST}`, { token: w.owner.token }), 404, "not_found");
  });

  test("C-493 C-494 C-496 the deliveries list is paginated attempts with status_code and created_at", { skip: WEBHOOKS_SKIP }, async () => {
    const h = await hooked(["order.paid"]);
    try {
      const paid = await paidFor(h.w);
      await waitAt(h.rx, h.path, 1, "order.paid");
      const items = await waitDeliveries(h);
      const mine = items.filter((d) => d.status_code === 200);
      assert.equal(mine.length, 1, `one successful attempt: ${JSON.stringify(items)}`);
      const d = mine[0];
      assert.ok(d);
      assert.equal(typeof d.status_code, "number");
      expectIso(d.created_at, "delivery.created_at");
      const page = expectOk(await api<Page<unknown>>("GET", `/api/orgs/${h.w.org.id}/webhooks/${h.hook.id}/deliveries`, { token: h.w.owner.token }));
      assert.ok(Array.isArray(page.items));
      assert.ok(page.next_cursor === null || typeof page.next_cursor === "string");
      assert.ok(paid.order.id);
    } finally {
      await h.rx.close();
    }
  });

  test("C-493 a webhook with no deliveries has an empty deliveries list", async () => {
    const w = await world();
    const { webhook } = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    const page = expectOk(await api<Page<unknown>>("GET", `/api/orgs/${w.org.id}/webhooks/${webhook.id}/deliveries`, { token: w.owner.token }));
    assert.deepEqual(page.items, []);
    assert.equal(page.next_cursor, null);
  });
});

async function waitDeliveries(h: { w: { owner: { token: string }; org: { id: string } }; hook: Webhook }): Promise<{ status_code: number | null; created_at: string }[]> {
  for (let i = 0; i < 40; i++) {
    const items = await deliveries(h.w.owner.token, h.w.org.id, h.hook.id);
    if (items.some((d) => d.status_code === 200)) return items;
    await quiet(500);
  }
  return assert.fail("the deliveries list never showed the successful attempt");
}

describe("webhook body validation", () => {
  test("C-485 a missing url or events is 400 validation_error", async () => {
    const w = await world();
    const p = `/api/orgs/${w.org.id}/webhooks`;
    for (const body of [{}, { events: ["order.paid"] }, { url: PUBLIC_URL }, { url: null, events: ["order.paid"] }, { url: PUBLIC_URL, events: null }]) {
      expectError(await api("POST", p, { token: w.owner.token, body }), 400, "validation_error");
    }
  });

  test("C-485 events must be a non-empty list of the known event types", async () => {
    const w = await world();
    for (const events of [[], ["order.created"], ["order.paid", "nope"], "order.paid", [1], [null], { 0: "order.paid" }, ["ORDER.PAID"]]) {
      expectError(await hookReq(w.owner.token, w.org.id, PUBLIC_URL, events), 400, "validation_error");
    }
  });

  test("C-485 C-525 a url that is not a string or not a URL is 400", async () => {
    const w = await world();
    for (const url of [42, true, ["https://example.com"], "", "not a url", "example.com/hook", "//example.com/hook", "https://"]) {
      expectError(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url, events: ["order.paid"] } }), 400, "validation_error");
    }
  });

  test("C-485 an oversized url is rejected with 4xx", async () => {
    const w = await world();
    const res = await hookReq(w.owner.token, w.org.id, `${PUBLIC_URL}/${"a".repeat(200_000)}`, ["order.paid"]);
    assert.ok(res.status === 400 || res.status === 413, `${res.req}: expected 400 or 413, got ${res.status}`);
    expectError(res, res.status);
  });
});

describe("webhook permissions", () => {
  test("C-131 C-680 C-681 C-682 C-683 the owner manages webhooks", async () => {
    const w = await world();
    const { webhook } = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    expectStatus(await api("GET", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token }), 200);
    expectStatus(await api("GET", `/api/orgs/${w.org.id}/webhooks/${webhook.id}/deliveries`, { token: w.owner.token }), 200);
    expectStatus(await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${webhook.id}`, { token: w.owner.token }), 204);
  });

  test("C-672 C-680 C-681 C-682 C-683 staff get 403 forbidden on every webhook route", async () => {
    const w = await world();
    const { webhook } = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    const t = w.staff.token;
    expectError(await hookReq(t, w.org.id, PUBLIC_URL), 403, "forbidden");
    expectError(await api("GET", `/api/orgs/${w.org.id}/webhooks`, { token: t }), 403, "forbidden");
    expectError(await api("GET", `/api/orgs/${w.org.id}/webhooks/${webhook.id}/deliveries`, { token: t }), 403, "forbidden");
    expectError(await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${webhook.id}`, { token: t }), 403, "forbidden");
    const list = expectOk(await api<Page<Webhook>>("GET", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token }));
    assert.deepEqual(list.items.map((h) => h.id), [webhook.id], "staff's delete changed nothing");
  });

  test("C-133 C-680 C-681 C-682 C-683 a non-member gets 404 on every webhook route", async () => {
    const w = await world();
    const { webhook } = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    const t = w.buyer.token;
    expectError(await hookReq(t, w.org.id, PUBLIC_URL), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/webhooks`, { token: t }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/webhooks/${webhook.id}/deliveries`, { token: t }), 404, "not_found");
    expectError(await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${webhook.id}`, { token: t }), 404, "not_found");
  });

  test("C-680 C-681 C-682 C-683 without a token every webhook route is 401", async () => {
    const w = await world();
    const { webhook } = await createHook(w.owner.token, w.org.id, PUBLIC_URL);
    expectError(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { body: { url: PUBLIC_URL, events: EVENT_TYPES } }), 401, "unauthenticated");
    expectError(await api("GET", `/api/orgs/${w.org.id}/webhooks`), 401, "unauthenticated");
    expectError(await api("GET", `/api/orgs/${w.org.id}/webhooks/${webhook.id}/deliveries`), 401, "unauthenticated");
    expectError(await api("DELETE", `/api/orgs/${w.org.id}/webhooks/${webhook.id}`), 401, "unauthenticated");
  });

  test("C-682 C-683 another org's webhook id through your own org is 404", async () => {
    const a = await world();
    const b = await world();
    const { webhook } = await createHook(b.owner.token, b.org.id, PUBLIC_URL);
    expectError(await api("DELETE", `/api/orgs/${a.org.id}/webhooks/${webhook.id}`, { token: a.owner.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${a.org.id}/webhooks/${webhook.id}/deliveries`, { token: a.owner.token }), 404, "not_found");
    const list = expectOk(await api<Page<Webhook>>("GET", `/api/orgs/${b.org.id}/webhooks`, { token: b.owner.token }));
    assert.deepEqual(list.items.map((h) => h.id), [webhook.id]);
  });

  test("C-133 a staff member of one org is a stranger to another org's webhooks", async () => {
    const a = await world();
    const b = await world();
    expectError(await hookReq(a.staff.token, b.org.id, PUBLIC_URL), 404, "not_found");
    const stranger = await register();
    expectError(await api("GET", `/api/orgs/${b.org.id}/webhooks`, { token: stranger.token }), 404, "not_found");
  });

  test("C-680 403 comes before 400 on webhook creation", async () => {
    const w = await world();
    expectError(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.staff.token, body: { url: 5, events: "x" } }), 403, "forbidden");
  });

  test("C-032 a webhook pointing at an allowed host is accepted", { skip: WEBHOOKS_SKIP }, async () => {
    const w = await world();
    const body = expectOk(await hookReq(w.owner.token, w.org.id, `http://${RECEIVER_HOST}:9/hook`, ["order.paid"]), 201);
    assert.equal(body.webhook.url, `http://${RECEIVER_HOST}:9/hook`);
  });
});
