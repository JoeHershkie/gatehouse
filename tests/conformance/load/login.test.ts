import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError } from "../lib/http.ts";
import { email, register } from "../lib/fixtures.ts";
import { no5xx } from "../lib/orders.ts";

function loginReq(e: string, password: string) {
  return api("POST", "/api/auth/login", { body: { email: e, password } });
}

describe("login rate limit under concurrency", () => {
  test("C-190 C-191 C-048 20 concurrent wrong passwords for one email: exactly 10 are 401 and the rest 429, then the right password is 429", async () => {
    const a = await register();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => loginReq(a.email, `wrong-password-${i}`)));
    no5xx(results);
    const statuses = results.map((r) => r.status);
    assert.ok(statuses.every((s) => s === 401 || s === 429), `statuses: ${statuses.join(",")}`);
    assert.equal(statuses.filter((s) => s === 401).length, 10, `401s among ${statuses.join(",")}`);
    for (const r of results) expectError(r, r.status, r.status === 401 ? "unauthenticated" : "rate_limited");
    expectError(await loginReq(a.email, a.password), 429, "rate_limited");
  });

  test("C-190 C-193 concurrent failures for one email never limit concurrent logins of other emails", async () => {
    const a = await register();
    const others = await Promise.all(Array.from({ length: 10 }, () => register()));
    const ghost = email("rlload");
    const results = await Promise.all([
      ...Array.from({ length: 15 }, (_, i) => loginReq(a.email, `wrong-${i}`)),
      ...Array.from({ length: 15 }, (_, i) => loginReq(ghost, `wrong-${i}`)),
      ...others.map((o) => loginReq(o.email, o.password)),
    ]);
    no5xx(results);
    for (const r of results.slice(30)) assert.equal(r.status, 200, `${r.req} for another email -> ${r.status} ${r.text.slice(0, 200)}`);
  });
});
