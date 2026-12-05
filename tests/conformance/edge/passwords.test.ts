import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectStatus } from "../lib/http.ts";
import { email } from "../lib/fixtures.ts";

function regReq(e: string, password: string) {
  return api("POST", "/api/auth/register", { body: { email: e, password, name: "Pass Word" } });
}

function loginReq(e: string, password: string) {
  return api("POST", "/api/auth/login", { body: { email: e, password } });
}

describe("password edges: length in characters at both bounds", { concurrency: true }, () => {
  test("C-178 nine two-byte characters (18 bytes) are under the minimum and are 400, and no account is made", async () => {
    const e = email("pw9");
    expectError(await regReq(e, "é".repeat(9)), 400, "validation_error");
    expectError(await loginReq(e, "é".repeat(9)), 401, "unauthenticated");
    expectStatus(await regReq(e, "é".repeat(10)), 201);
  });

  test("C-179 1,025 two-byte characters are over the maximum and are 400, and no account is made", async () => {
    const e = email("pw1025");
    expectError(await regReq(e, "é".repeat(1025)), 400, "validation_error");
    const res = await regReq(e, "é".repeat(1024));
    assert.equal(res.status, 201, `the email stays free after the refused register: ${res.req} -> ${res.status} ${res.text}`);
  });

  test("C-179 C-185 two passwords whose first 72 bytes are the same multi-byte characters are different passwords", async () => {
    const e = email("pw72");
    const prefix = "é".repeat(36);
    expectStatus(await regReq(e, `${prefix}-one`), 201);
    expectError(await loginReq(e, `${prefix}-two`), 401, "unauthenticated");
    expectError(await loginReq(e, prefix), 401, "unauthenticated");
    expectStatus(await loginReq(e, `${prefix}-one`), 200);
  });
});
