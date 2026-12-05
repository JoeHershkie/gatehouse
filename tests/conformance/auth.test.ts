import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus } from "./lib/http.ts";
import { email, register, uid, PASSWORD } from "./lib/fixtures.ts";
import type { User } from "./lib/fixtures.ts";
import { dbDump, findStack, DOCKER_SKIP } from "./lib/docker.ts";

type AuthBody = { user: User; token: string };

function regReq(body: unknown) {
  return api<AuthBody>("POST", "/api/auth/register", { body });
}

function loginReq(e: string, password: string) {
  return api<AuthBody>("POST", "/api/auth/login", { body: { email: e, password } });
}

function assertCleanUser(u: unknown, secrets: string[], where: string): void {
  assert.ok(u && typeof u === "object", `${where}: user object missing`);
  for (const k of Object.keys(u)) {
    assert.ok(!/pass|hash|token|secret|salt/i.test(k), `${where}: user object has field ${k}`);
  }
  const s = JSON.stringify(u);
  for (const secret of secrets) assert.ok(!s.includes(secret), `${where}: user object contains a secret value`);
}

describe("register", () => {
  test("C-149 C-150 register returns 201 with {user, token}", async () => {
    const e = email("reg");
    const res = await regReq({ email: e, password: PASSWORD, name: "Reg Person" });
    const body = expectOk(res, 201);
    assert.equal(typeof body.token, "string");
    assert.ok(body.token.length > 0);
    assert.equal(body.user.email.toLowerCase(), e.toLowerCase());
    assert.equal(body.user.name, "Reg Person");
    assert.equal(typeof body.user.id, "string");
  });

  test("C-100 user objects carry id, email and name", async () => {
    const a = await register({ name: "Field Person" });
    assert.equal(typeof a.user.id, "string");
    assert.ok(a.user.id.length > 0);
    assert.equal(typeof a.user.email, "string");
    assert.equal(a.user.name, "Field Person");
    const me = expectOk(await api<{ user: User }>("GET", "/api/me", { token: a.token }));
    assert.equal(me.user.id, a.user.id);
    assert.equal(typeof me.user.email, "string");
    assert.equal(me.user.name, "Field Person");
  });

  test("C-151 register needs no auth and ignores an Authorization header", async () => {
    const res = await api<AuthBody>("POST", "/api/auth/register", {
      token: "garbage-token",
      body: { email: email("anon"), password: PASSWORD, name: "Anon" },
    });
    expectStatus(res, 201);
  });

  test("C-150 register rejects a missing, null, empty or wrongly typed field with 400", async () => {
    const good = { email: email("f"), password: PASSWORD, name: "Field" };
    const bad: unknown[] = [
      { password: PASSWORD, name: "x" },
      { email: email("f"), name: "x" },
      { email: email("f"), password: PASSWORD },
      { ...good, email: null },
      { ...good, password: null },
      { ...good, name: null },
      { ...good, email: 12345 },
      { ...good, password: 12345678901 },
      { ...good, name: 42 },
      { ...good, email: "" },
      { ...good, email: ["a@example.com"] },
      { ...good, name: { first: "x" } },
      {},
      [],
      "string-body",
    ];
    for (const body of bad) expectError(await regReq(body), 400, "validation_error");
  });

  test("C-178 a password of 9 characters is rejected and 10 is accepted", async () => {
    expectError(await regReq({ email: email("p9"), password: "a".repeat(9), name: "P" }), 400, "validation_error");
    expectError(await regReq({ email: email("p0"), password: "", name: "P" }), 400, "validation_error");
    expectError(await regReq({ email: email("p1"), password: "a", name: "P" }), 400, "validation_error");
    const e = email("p10");
    expectStatus(await regReq({ email: e, password: "a".repeat(10), name: "P" }), 201);
    expectStatus(await loginReq(e, "a".repeat(10)), 200);
  });

  test("C-179 a password of 1,024 characters is accepted and 1,025 is rejected", async () => {
    const e = email("p1024");
    const long = "b".repeat(1024);
    expectStatus(await regReq({ email: e, password: long, name: "P" }), 201);
    expectStatus(await loginReq(e, long), 200);
    expectError(await regReq({ email: email("p1025"), password: "b".repeat(1025), name: "P" }), 400, "validation_error");
    expectError(await regReq({ email: email("p9999"), password: "b".repeat(100_000), name: "P" }), 400, "validation_error");
  });

  test("C-178 C-179 password length counts characters, not bytes", async () => {
    const e1 = email("u10");
    expectStatus(await regReq({ email: e1, password: "é".repeat(10), name: "P" }), 201);
    expectStatus(await loginReq(e1, "é".repeat(10)), 200);
    const e2 = email("u1024");
    expectStatus(await regReq({ email: e2, password: "é".repeat(1024), name: "P" }), 201);
    expectStatus(await loginReq(e2, "é".repeat(1024)), 200);
  });

  test("C-179 C-185 a long password is compared in full, not truncated", async () => {
    const e = email("trunc");
    const pw = `${"c".repeat(80)}-tail-one`;
    await register({ email: e, password: pw });
    expectError(await loginReq(e, `${"c".repeat(80)}-tail-two`), 401, "unauthenticated");
    expectError(await loginReq(e, "c".repeat(80)), 401, "unauthenticated");
    expectStatus(await loginReq(e, pw), 200);
  });

  test("C-101 C-181 C-065 a duplicate email on register returns 409 email_taken", async () => {
    const a = await register();
    expectError(await regReq({ email: a.email, password: PASSWORD, name: "Again" }), 409, "email_taken");
    expectError(await regReq({ email: a.email, password: "different-password", name: "Other" }), 409, "email_taken");
  });

  test("C-102 C-182 the register duplicate check ignores case", async () => {
    const lower = `case-${uid()}@example.com`;
    await register({ email: lower });
    expectError(await regReq({ email: lower.toUpperCase(), password: PASSWORD, name: "Upper" }), 409, "email_taken");
    const mixed = `MiXeD-${uid()}@Example.COM`;
    await register({ email: mixed });
    expectError(await regReq({ email: mixed.toLowerCase(), password: PASSWORD, name: "Lower" }), 409, "email_taken");
  });

  test("C-184 registration reveals a taken email with 409 email_taken", async () => {
    const a = await register();
    const res = await regReq({ email: a.email, password: PASSWORD, name: "Probe" });
    expectError(res, 409, "email_taken");
  });

  test("C-208 C-209 the register response user has no password hash or token", async () => {
    const pw = `secret-${uid()}-pw`;
    const res = await regReq({ email: email("clean"), password: pw, name: "Clean" });
    const body = expectOk(res, 201);
    assertCleanUser(body.user, [pw, body.token], "register");
  });
});

describe("login", () => {
  test("C-152 C-153 login returns 200 with {user, token} for the registered user", async () => {
    const a = await register();
    const body = expectOk(await loginReq(a.email, a.password));
    assert.equal(typeof body.token, "string");
    assert.ok(body.token.length > 0);
    assert.equal(body.user.id, a.user.id);
    const me = expectOk(await api<{ user: User }>("GET", "/api/me", { token: body.token }));
    assert.equal(me.user.id, a.user.id);
  });

  test("C-154 login needs no auth and ignores an Authorization header", async () => {
    const a = await register();
    expectStatus(await api("POST", "/api/auth/login", { token: "garbage-token", body: { email: a.email, password: a.password } }), 200);
  });

  test("C-153 login rejects a missing, null or wrongly typed field with 400", async () => {
    const a = await register();
    const bad: unknown[] = [
      { password: a.password },
      { email: a.email },
      { email: null, password: a.password },
      { email: a.email, password: null },
      { email: 5, password: a.password },
      { email: a.email, password: 1234567890 },
      {},
    ];
    for (const body of bad) expectError(await api("POST", "/api/auth/login", { body }), 400, "validation_error");
  });

  test("C-102 C-183 login matches the email case-insensitively", async () => {
    const e = `login-${uid()}@example.com`;
    const a = await register({ email: e });
    const up = expectOk(await loginReq(e.toUpperCase(), a.password));
    assert.equal(up.user.id, a.user.id);
    const mixed = `Mixed-${uid()}@Example.com`;
    const b = await register({ email: mixed });
    const low = expectOk(await loginReq(mixed.toLowerCase(), b.password));
    assert.equal(low.user.id, b.user.id);
  });

  test("C-185 a wrong password returns 401 unauthenticated", async () => {
    const a = await register();
    expectError(await loginReq(a.email, "wrong-password-123"), 401, "unauthenticated");
  });

  test("C-185 an unknown email returns 401 unauthenticated", async () => {
    expectError(await loginReq(email("ghost"), "whatever-password"), 401, "unauthenticated");
  });

  test("C-184 C-186 login failure is identical whether or not the email exists", async () => {
    const a = await register();
    const wrong = await loginReq(a.email, "wrong-password-123");
    const ghost = await loginReq(email("nobody"), "wrong-password-123");
    expectError(wrong, 401, "unauthenticated");
    expectError(ghost, 401, "unauthenticated");
    assert.equal(wrong.err?.message, ghost.err?.message, "same message for unknown email and wrong password");
    assert.deepEqual(wrong.json, ghost.json, "same body for unknown email and wrong password");
  });

  test("C-208 C-209 the login response user has no password hash or token", async () => {
    const a = await register();
    const body = expectOk(await loginReq(a.email, a.password));
    assertCleanUser(body.user, [a.password, body.token, a.token], "login");
  });
});

describe("session", () => {
  test("C-157 GET /api/me returns 200 {user} for the token's user", async () => {
    const a = await register({ name: "Me Person" });
    const me = expectOk(await api<{ user: User }>("GET", "/api/me", { token: a.token }));
    assert.equal(me.user.id, a.user.id);
    assert.equal(me.user.email, a.user.email);
    assert.equal(me.user.name, "Me Person");
  });

  test("C-158 GET /api/me without a valid token is 401", async () => {
    expectError(await api("GET", "/api/me"), 401, "unauthenticated");
    expectError(await api("GET", "/api/me", { token: "nope" }), 401, "unauthenticated");
  });

  test("C-208 C-209 GET /api/me returns a user with no password hash or token", async () => {
    const a = await register();
    const me = expectOk(await api<{ user: User }>("GET", "/api/me", { token: a.token }));
    assertCleanUser(me.user, [a.password, a.token], "me");
  });

  test("C-155 logout returns 204 with no body", async () => {
    const a = await register();
    const res = await api("POST", "/api/auth/logout", { token: a.token });
    expectStatus(res, 204);
    assert.equal(res.text, "");
  });

  test("C-156 logout without a valid token is 401", async () => {
    expectError(await api("POST", "/api/auth/logout"), 401, "unauthenticated");
    expectError(await api("POST", "/api/auth/logout", { token: "not-a-token" }), 401, "unauthenticated");
  });

  test("C-189 after logout that token is rejected with 401", async () => {
    const a = await register();
    expectStatus(await api("POST", "/api/auth/logout", { token: a.token }), 204);
    expectError(await api("GET", "/api/me", { token: a.token }), 401, "unauthenticated");
    expectError(await api("POST", "/api/orgs", { token: a.token, body: { name: "x", slug: `s-${uid()}` } }), 401, "unauthenticated");
    expectError(await api("POST", "/api/auth/logout", { token: a.token }), 401, "unauthenticated");
  });

  test("C-189 logout revokes only that token; another token of the same user still works", async () => {
    const a = await register();
    const second = expectOk(await loginReq(a.email, a.password)).token;
    assert.notEqual(second, a.token);
    expectStatus(await api("POST", "/api/auth/logout", { token: a.token }), 204);
    expectError(await api("GET", "/api/me", { token: a.token }), 401, "unauthenticated");
    const me = expectOk(await api<{ user: User }>("GET", "/api/me", { token: second }));
    assert.equal(me.user.id, a.user.id);
    const third = expectOk(await loginReq(a.email, a.password)).token;
    expectOk(await api("GET", "/api/me", { token: third }));
  });
});

describe("login rate limit", () => {
  async function failTimes(e: string, n: number): Promise<void> {
    for (let i = 1; i <= n; i++) expectError(await loginReq(e, `wrong-password-${i}`), 401, "unauthenticated");
  }

  test("C-190 C-191 C-083 C-048 ten failed logins are 401, the eleventh attempt is 429 rate_limited", async () => {
    const a = await register();
    await failTimes(a.email, 10);
    expectError(await loginReq(a.email, "wrong-password-11"), 429, "rate_limited");
  });

  test("C-194 once limited, the right password is also 429", async () => {
    const a = await register();
    await failTimes(a.email, 10);
    expectError(await loginReq(a.email, a.password), 429, "rate_limited");
    expectError(await loginReq(a.email, a.password), 429, "rate_limited");
  });

  test("C-191 nine failures do not limit: the right password still logs in", async () => {
    const a = await register();
    await failTimes(a.email, 9);
    expectStatus(await loginReq(a.email, a.password), 200);
  });

  test("C-193 the limit is scoped to that email; another email logs in normally", async () => {
    const a = await register();
    const b = await register();
    await failTimes(a.email, 10);
    expectError(await loginReq(a.email, a.password), 429, "rate_limited");
    expectStatus(await loginReq(b.email, b.password), 200);
    expectError(await loginReq(b.email, "wrong-password-x"), 401, "unauthenticated");
  });

  test("C-183 C-193 failures count against the email whatever its case", async () => {
    const e = `rl-${uid()}@example.com`;
    const a = await register({ email: e });
    for (let i = 0; i < 10; i++) expectError(await loginReq(i % 2 ? e.toUpperCase() : e, `bad-password-${i}`), 401, "unauthenticated");
    expectError(await loginReq(e, a.password), 429, "rate_limited");
    expectError(await loginReq(e.toUpperCase(), a.password), 429, "rate_limited");
  });

  test("C-184 C-190 an unknown email is limited the same way, so the limit reveals nothing", async () => {
    const ghost = email("rlghost");
    await failTimes(ghost, 10);
    expectError(await loginReq(ghost, "wrong-password-11"), 429, "rate_limited");
  });

  test("C-190 C-191 successful logins never count toward the limit", async () => {
    const a = await register();
    for (let i = 0; i < 15; i++) expectStatus(await loginReq(a.email, a.password), 200);
    await failTimes(a.email, 9);
    for (let i = 0; i < 5; i++) expectStatus(await loginReq(a.email, a.password), 200);
    expectError(await loginReq(a.email, "wrong-password-10"), 401, "unauthenticated");
  });

  test("C-190 C-191 30 concurrent logins with the right password all succeed", async () => {
    const a = await register();
    const results = await Promise.all(Array.from({ length: 30 }, () => loginReq(a.email, a.password)));
    for (const r of results) expectStatus(r, 200);
  });

  test("C-193 a limited email does not block that user's existing tokens", async () => {
    const a = await register();
    await failTimes(a.email, 10);
    expectError(await loginReq(a.email, a.password), 429, "rate_limited");
    expectOk(await api("GET", "/api/me", { token: a.token }));
  });
});

describe("password storage", () => {
  test("C-180 passwords are stored only as a slow salted hash", async (t) => {
    const stack = await findStack();
    if (!stack) {
      t.skip(DOCKER_SKIP);
      return;
    }
    const pw = `plain-${uid()}-text`;
    const a = await register({ password: pw });
    const b = await register({ password: pw });
    const dump = await dbDump(stack);
    assert.ok(!dump.includes(pw), "the plaintext password appears in the database");
    const rowA = dump.split("\n").find((l) => l.toLowerCase().includes(a.email.toLowerCase()));
    const rowB = dump.split("\n").find((l) => l.toLowerCase().includes(b.email.toLowerCase()));
    assert.ok(rowA && rowB, "user rows not found in the database dump");
    const marker = /\$2[aby]\$\d\d\$|\$argon2(id|i|d)\$|scrypt/i;
    assert.match(rowA, marker, "the stored hash is not bcrypt, scrypt or argon2");
    const fields = (row: string) => new Set(row.split("\t").filter((f) => f.length >= 20));
    const shared = [...fields(rowA)].filter((f) => fields(rowB).has(f) && marker.test(f));
    assert.equal(shared.length, 0, "two users with the same password have the same stored hash: no salt");
  });
});
