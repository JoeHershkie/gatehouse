import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { CARD_DECLINED, CARD_OK, key, order, payReq, register, world } from "../lib/fixtures.ts";
import type { Webhook } from "../lib/fixtures.ts";
import { appLogs, findStack, DOCKER_SKIP } from "../lib/docker.ts";
import { ALLOWED_HOSTS, RECEIVER_HOST, WEBHOOKS_SKIP } from "../lib/webhooks.ts";

const HASHLIKE = /\$2[aby]\$\d\d\$|\$argon2(id|i|d)\$|\$scrypt\$|scrypt:|pbkdf2/i;

function lacks<T>(res: Res<T>, secret: string, what: string): void {
  assert.ok(!res.text.includes(secret), `${res.req}: response contains the ${what}`);
}

function noHash<T>(res: Res<T>): void {
  assert.ok(!HASHLIKE.test(res.text), `${res.req}: response contains something like a password hash: ${res.text.slice(0, 200)}`);
  assert.ok(!/password/i.test(res.text.replace(/"message":"[^"]*"/g, "")), `${res.req}: response has a password field`);
}

async function webhookUrl(): Promise<string> {
  return Promise.resolve(`http://${RECEIVER_HOST}:9/secret-check`);
}

describe("secrets stay out of responses and logs", () => {
  test("C-548 C-208 no response carries a password or a password hash", async () => {
    const pw = `pw-${key()}`;
    const a = await register({ password: pw });
    const w = await world();
    await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.owner.token, body: { email: a.email, role: "staff" } });
    const responses = [
      await api("POST", "/api/auth/login", { body: { email: a.email, password: pw } }),
      await api("GET", "/api/me", { token: a.token }),
      await api("GET", "/api/orgs", { token: a.token }),
      await api("GET", `/api/orgs/${w.org.id}/members`, { token: a.token }),
      await api("PATCH", `/api/orgs/${w.org.id}/members/${a.user.id}`, { token: w.owner.token, body: { role: "staff" } }),
      await api("POST", "/api/auth/register", { body: { email: `s-${key()}@example.com`, password: pw, name: "S" } }),
    ];
    for (const r of responses) {
      assert.ok(r.status < 300, `${r.req}: ${r.status} ${r.text.slice(0, 200)}`);
      lacks(r, pw, "password");
      noHash(r);
    }
  });

  test("C-549 C-209 a token appears only in the token field of register and login", async () => {
    const pw = `pw-${key()}`;
    const reg = await api<{ user: Record<string, unknown>; token: string }>("POST", "/api/auth/register", { body: { email: `t-${key()}@example.com`, password: pw, name: "T" } });
    expectOk(reg, 201);
    const token = reg.body.token;
    assert.equal(typeof token, "string");
    assert.ok(!JSON.stringify(reg.body.user).includes(token), "register user object contains the token");
    const org = expectOk(await api<{ org: { id: string } }>("POST", "/api/orgs", { token, body: { name: "T", slug: `org-${key().slice(2, 14)}` } }), 201);
    const login = await api<{ user: Record<string, unknown>; token: string }>("POST", "/api/auth/login", { body: { email: reg.body.user.email, password: pw } });
    expectOk(login);
    assert.ok(!JSON.stringify(login.body.user).includes(login.body.token), "login user object contains the token");
    for (const r of [
      await api("GET", "/api/me", { token }),
      await api("GET", "/api/orgs", { token }),
      await api("GET", `/api/orgs/${org.org.id}`, { token }),
      await api("GET", `/api/orgs/${org.org.id}/members`, { token }),
    ]) {
      expectOk(r);
      lacks(r, token, "token");
      lacks(r, login.body.token, "token");
    }
  });

  test("C-550 C-486 C-489 a webhook secret appears only in the create response", { skip: WEBHOOKS_SKIP }, async () => {
    const w = await world();
    const created = expectOk(
      await api<{ webhook: Webhook; secret: string }>("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url: await webhookUrl(), events: ["order.paid"] } }),
      201,
    );
    const secret = created.secret;
    assert.equal(typeof secret, "string");
    assert.ok(secret.length >= 16, "secret too short");
    assert.equal(created.webhook.secret, undefined, "the secret is beside the webhook, not inside it");
    for (const r of [
      await api("GET", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token }),
      await api("GET", `/api/orgs/${w.org.id}/webhooks/${created.webhook.id}/deliveries`, { token: w.owner.token }),
      await api("GET", `/api/orgs/${w.org.id}`, { token: w.owner.token }),
    ]) {
      expectOk(r);
      lacks(r, secret, "webhook secret");
    }
  });

  test("C-551 C-349 no response carries a full card number", async () => {
    const w = await world();
    const o1 = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const paid = await payReq(w.buyer.token, o1.order.id, CARD_OK);
    const o2 = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const declined = await payReq(w.buyer.token, o2.order.id, CARD_DECLINED);
    const bad = await payReq(w.buyer.token, o2.order.id, "4111111111111111");
    const reads = [
      paid,
      declined,
      bad,
      await api("GET", `/api/orders/${o1.order.id}`, { token: w.buyer.token }),
      await api("GET", `/api/orders/${o2.order.id}`, { token: w.owner.token }),
      await api("GET", "/api/me/orders", { token: w.buyer.token }),
      await api("GET", `/api/orgs/${w.org.id}/orders`, { token: w.staff.token }),
      await api("GET", `/api/orgs/${w.org.id}/ledger`, { token: w.owner.token }),
    ];
    for (const r of reads) {
      for (const card of [CARD_OK, CARD_DECLINED, "4111111111111111"]) lacks(r, card, "card number");
    }
    const last4 = (paid.json as { order?: { card_last4?: unknown } } | null)?.order?.card_last4;
    assert.ok(last4 === undefined || last4 === null || last4 === "4242", `card_last4 must be at most the last four digits, got ${String(last4)}`);
  });

  test("C-552 C-348 C-548 C-549 C-550 C-551 app logs never contain a password, token, webhook secret or card number", async (t) => {
    const stack = await findStack();
    if (!stack) {
      t.skip(DOCKER_SKIP);
      return;
    }
    const pw = `logpw-${key()}`;
    const a = await register({ password: pw });
    const login = expectOk(await api<{ token: string }>("POST", "/api/auth/login", { body: { email: a.email, password: pw } }));
    await api("POST", "/api/auth/login", { body: { email: a.email, password: `${pw}-wrong` } });
    const w = await world();
    const o = await order(a.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    await payReq(a.token, o.order.id, "4111111111111111");
    await payReq(a.token, o.order.id, CARD_DECLINED);
    await payReq(a.token, o.order.id, CARD_OK);
    let secret: string | undefined;
    if (ALLOWED_HOSTS.length) {
      const hook = await api<{ secret: string }>("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url: await webhookUrl(), events: ["order.paid"] } });
      if (hook.status === 201) secret = hook.body.secret;
    }
    await api("GET", "/api/me", { token: login.token });
    await api("POST", "/api/auth/logout", { token: login.token });
    const logs = await appLogs(stack);
    for (const [what, s] of [
      ["password", pw],
      ["wrong password", `${pw}-wrong`],
      ["register token", a.token],
      ["login token", login.token],
      ["card number", CARD_OK],
      ["declined card number", CARD_DECLINED],
      ["invalid card number", "4111111111111111"],
      ...(secret ? [["webhook secret", secret]] : []),
    ] as [string, string][]) {
      assert.ok(!logs.includes(s), `app logs contain the ${what}`);
    }
  });
});
