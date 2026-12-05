import crypto, { randomBytes } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { one } from "../../../src/shared/db.ts";
import { hashToken } from "../../../src/shared/auth.ts";
import { pruneStale } from "../../../src/modules/identity/lockout.ts";
import { PASSWORD, call, errorCode, register, startHarness, uniqueEmail, type Harness } from "./harness.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h.close();
});

const login = (email: string, password = PASSWORD) => call(h.app, "POST", "/api/auth/login", { body: { email, password } });

test("register returns 201 with the user and a token, and never the password hash", async () => {
  const email = uniqueEmail();
  const res = await call(h.app, "POST", "/api/auth/register", { body: { email, password: PASSWORD, name: "Ann" } });
  assert.equal(res.statusCode, 201);
  const body = res.json<{ user: Record<string, unknown>; token: string }>();
  assert.deepEqual(Object.keys(body).sort(), ["token", "user"]);
  assert.deepEqual(Object.keys(body.user).sort(), ["created_at", "email", "id", "name"]);
  assert.equal(body.user.email, email);
  assert.equal(body.user.name, "Ann");
  assert.match(String(body.user.created_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(body.token.length >= 32);
  assert.ok(!res.body.includes(PASSWORD));
  const me = await call(h.app, "GET", "/api/me", { token: body.token });
  assert.equal(me.statusCode, 200);
  assert.deepEqual(me.json(), { user: body.user });
});

test("the stored password is a salted scrypt hash", async () => {
  const a = await register(h.app);
  const row = await one<{ password_hash: string }>(h.db, "SELECT password_hash FROM users WHERE id = $1", [a.id]);
  assert.match(row?.password_hash ?? "", /^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$/);
  assert.ok(!row?.password_hash.includes(PASSWORD));
});

test("a duplicate email in any case is 409 email_taken, also when registered concurrently", async () => {
  const email = uniqueEmail("Dup");
  await register(h.app, email);
  const res = await call(h.app, "POST", "/api/auth/register", { body: { email: email.toUpperCase(), password: PASSWORD, name: "B" } });
  assert.equal(res.statusCode, 409);
  assert.equal(errorCode(res), "email_taken");

  const racer = uniqueEmail("race");
  const all = await Promise.all(
    Array.from({ length: 5 }, () => call(h.app, "POST", "/api/auth/register", { body: { email: racer, password: PASSWORD, name: "R" } })),
  );
  assert.deepEqual(all.map((r) => r.statusCode).sort(), [201, 409, 409, 409, 409]);
});

test("register rejects bad input with 400 validation_error", async () => {
  for (const body of [
    { email: uniqueEmail(), password: "short", name: "A" },
    { email: uniqueEmail(), password: "x".repeat(1025), name: "A" },
    { email: "nope", password: PASSWORD, name: "A" },
    { email: uniqueEmail(), password: PASSWORD },
    { email: uniqueEmail(), password: PASSWORD, name: 7 },
  ]) {
    const res = await call(h.app, "POST", "/api/auth/register", { body });
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(errorCode(res), "validation_error");
  }
  const bad = await h.app.inject({ method: "POST", url: "/api/auth/register", payload: "{not json", headers: { "content-type": "application/json" } });
  assert.equal(bad.statusCode, 400);
});

test("login is case-insensitive on email and returns 200 with a fresh token", async () => {
  const a = await register(h.app, uniqueEmail("Mixed"));
  const res = await login(a.email.toUpperCase());
  assert.equal(res.statusCode, 200);
  const body = res.json<{ user: { id: string }; token: string }>();
  assert.equal(body.user.id, a.id);
  assert.notEqual(body.token, a.token);
  assert.equal((await call(h.app, "GET", "/api/me", { token: body.token })).statusCode, 200);
});

test("login failure is the same 401 for a wrong password and an unknown email", async () => {
  const a = await register(h.app);
  const wrong = await login(a.email, "wrong password!");
  const unknown = await login(uniqueEmail("ghost"), "wrong password!");
  assert.equal(wrong.statusCode, 401);
  assert.equal(unknown.statusCode, 401);
  assert.deepEqual(wrong.json(), unknown.json());
  assert.equal(errorCode(wrong), "unauthenticated");
});

test("logout returns 204 and revokes only the token it was called with", async () => {
  const a = await register(h.app);
  const second = (await login(a.email)).json<{ token: string }>().token;
  const out = await call(h.app, "POST", "/api/auth/logout", { token: a.token });
  assert.equal(out.statusCode, 204);
  assert.equal(out.body, "");
  const after = await call(h.app, "GET", "/api/me", { token: a.token });
  assert.equal(after.statusCode, 401);
  assert.equal(errorCode(after), "unauthenticated");
  assert.equal((await call(h.app, "POST", "/api/auth/logout", { token: a.token })).statusCode, 401);
  assert.equal((await call(h.app, "GET", "/api/me", { token: second })).statusCode, 200);
});

test("tokens last 24 hours and an expired token is 401", async () => {
  const a = await register(h.app);
  const row = await one<{ secs: number }>(
    h.db,
    "SELECT extract(epoch FROM expires_at - created_at)::int AS secs FROM sessions WHERE token_hash = $1",
    [hashToken(a.token)],
  );
  assert.equal(row?.secs, 86_400);
  await h.db.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [hashToken(a.token)]);
  assert.equal((await call(h.app, "GET", "/api/me", { token: a.token })).statusCode, 401);
});

test("logout and me need a token", async () => {
  assert.equal((await call(h.app, "POST", "/api/auth/logout")).statusCode, 401);
  assert.equal((await call(h.app, "GET", "/api/me")).statusCode, 401);
  assert.equal((await call(h.app, "GET", "/api/me", { token: "garbage" })).statusCode, 401);
});

test("after 10 failed logins the 11th attempt is 429 even with the right password, for that email only", async () => {
  const a = await register(h.app);
  const other = await register(h.app);
  for (let i = 0; i < 10; i++) assert.equal((await login(a.email.toUpperCase(), "wrong password!")).statusCode, 401);
  const locked = await login(a.email);
  assert.equal(locked.statusCode, 429);
  assert.equal(errorCode(locked), "rate_limited");
  assert.equal((await login(other.email)).statusCode, 200);
  assert.equal((await call(h.app, "GET", "/api/me", { token: a.token })).statusCode, 200);
});

test("the lockout lifts when the 60 second window passes", async () => {
  const a = await register(h.app);
  for (let i = 0; i < 10; i++) await login(a.email, "wrong password!");
  assert.equal((await login(a.email)).statusCode, 429);
  await h.db.query("UPDATE login_failures SET created_at = created_at - interval '61 seconds' WHERE email_lower = lower($1)", [a.email]);
  assert.equal((await login(a.email)).statusCode, 200);
});

test("a successful login does not count as a failure, and unknown emails are locked out too", async () => {
  const a = await register(h.app);
  for (let i = 0; i < 12; i++) assert.equal((await login(a.email)).statusCode, 200);
  const ghost = uniqueEmail("ghost");
  for (let i = 0; i < 10; i++) assert.equal((await login(ghost, "wrong password!")).statusCode, 401);
  assert.equal((await login(ghost, "wrong password!")).statusCode, 429);
});

test("concurrent failed logins never let more than 10 through", async () => {
  const a = await register(h.app);
  const all = await Promise.all(Array.from({ length: 20 }, () => login(a.email, "wrong password!")));
  const codes = all.map((r) => r.statusCode);
  assert.equal(codes.filter((c) => c === 401).length, 10);
  assert.equal(codes.filter((c) => c === 429).length, 10);
  assert.equal((await login(a.email)).statusCode, 429);
});

test("30 concurrent logins with the right password all succeed, and failures still lock after 10", async () => {
  const a = await register(h.app);
  const all = await Promise.all(Array.from({ length: 30 }, () => login(a.email)));
  assert.deepEqual(all.map((r) => r.statusCode), Array.from({ length: 30 }, () => 200));
  const mixed = await Promise.all([
    ...Array.from({ length: 20 }, () => login(a.email, "wrong password!")),
    ...Array.from({ length: 5 }, () => login(a.email)),
  ]);
  const failed = mixed.slice(0, 20).map((r) => r.statusCode);
  assert.equal(failed.filter((c) => c === 401).length, 10);
  assert.equal(failed.filter((c) => c === 429).length, 10);
  assert.ok(mixed.slice(20).every((r) => r.statusCode === 200 || r.statusCode === 429));
  assert.equal((await login(a.email)).statusCode, 429);
});

test("login with an oversized email is the same 401 as any failed login, never a 5xx, and records nothing", async () => {
  const huge = `${randomBytes(6 * 1024).toString("hex")}@example.com`;
  const res = await login(huge, "wrong password!");
  assert.equal(res.statusCode, 401);
  assert.equal(errorCode(res), "unauthenticated");
  const unknown = await login(uniqueEmail("ghost"), "wrong password!");
  assert.deepEqual(res.json(), unknown.json());
  const multibyte = await login(`${Array.from(randomBytes(4 * 1024), (b) => String.fromCodePoint(0x4e00 + b * 37)).join("")}@example.com`, "wrong password!");
  assert.equal(multibyte.statusCode, 401);
  const rows = await one<{ n: number }>(h.db, "SELECT count(*)::int AS n FROM login_failures WHERE length(email_lower) > 254");
  assert.equal(rows?.n, 0);
});

async function scryptCalls(run: () => Promise<void>): Promise<number> {
  const original = crypto.scrypt;
  let calls = 0;
  crypto.scrypt = new Proxy(original, {
    apply(target, thisArg, args) {
      calls++;
      return Reflect.apply(target, thisArg, args) as unknown;
    },
  });
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    crypto.scrypt = original;
    syncBuiltinESMExports();
  }
  return calls;
}

test("a login password over 1,024 characters is never hashed, is the same 401, and counts toward the lockout", async () => {
  const a = await register(h.app);
  const unknown = await login(uniqueEmail("ghost"), "wrong password!");
  const long = randomBytes(75 * 1024).toString("base64");
  const hashed = await scryptCalls(async () => {
    for (let i = 0; i < 10; i++) {
      const res = await login(a.email, long);
      assert.equal(res.statusCode, 401);
      assert.deepEqual(res.json(), unknown.json());
    }
    assert.equal((await login(uniqueEmail("ghost"), long)).statusCode, 401);
    assert.equal((await login(`${randomBytes(6 * 1024).toString("hex")}@example.com`, long)).statusCode, 401);
  });
  assert.equal(hashed, 0);
  assert.equal((await login(a.email)).statusCode, 429);
});

test("a password of 1,024 characters outside the BMP registers and logs in, and one character more is refused unhashed", async () => {
  const email = uniqueEmail();
  const password = "\u{1F600}".repeat(1024);
  assert.equal((await call(h.app, "POST", "/api/auth/register", { body: { email, password, name: "Emoji" } })).statusCode, 201);
  assert.equal((await login(email, password)).statusCode, 200);
  const hashed = await scryptCalls(async () => {
    assert.equal((await login(email, `${password}x`)).statusCode, 401);
  });
  assert.equal(hashed, 0);
});

test("a login password that is not a string is still 400", async () => {
  const a = await register(h.app);
  const res = await call(h.app, "POST", "/api/auth/login", { body: { email: a.email, password: 12345678901 } });
  assert.equal(res.statusCode, 400);
  assert.equal(errorCode(res), "validation_error");
});

test("the pruner deletes sessions expired or revoked more than a day ago and keeps the rest", async () => {
  const live = await register(h.app);
  const expiredLongAgo = await register(h.app);
  const revokedLongAgo = await register(h.app);
  const expiredRecently = await register(h.app);
  const revokedRecently = await register(h.app);
  const age = async (a: { token: string }, set: string): Promise<void> => {
    await h.db.query(`UPDATE sessions SET ${set} WHERE token_hash = $1`, [hashToken(a.token)]);
  };
  await age(expiredLongAgo, "created_at = now() - interval '49 hours', expires_at = now() - interval '25 hours'");
  await age(revokedLongAgo, "revoked_at = now() - interval '25 hours'");
  await age(expiredRecently, "created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'");
  await age(revokedRecently, "revoked_at = now() - interval '1 hour'");
  await pruneStale(h.db);
  const kept = async (a: { token: string }): Promise<boolean> =>
    (await one(h.db, "SELECT 1 FROM sessions WHERE token_hash = $1", [hashToken(a.token)])) !== undefined;
  assert.equal(await kept(live), true);
  assert.equal(await kept(expiredLongAgo), false);
  assert.equal(await kept(revokedLongAgo), false);
  assert.equal(await kept(expiredRecently), true);
  assert.equal(await kept(revokedRecently), true);
  assert.equal((await call(h.app, "GET", "/api/me", { token: live.token })).statusCode, 200);
});
