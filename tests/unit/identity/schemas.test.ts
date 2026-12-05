import { test } from "node:test";
import assert from "node:assert/strict";
import { AddMemberBody, CreateOrgBody, RegisterBody, UpdateMemberBody, mayBeStoredPassword } from "../../../src/modules/identity/schemas.ts";
import { ApiError } from "../../../src/shared/errors.ts";
import { parse } from "../../../src/shared/validate.ts";

const is400 = (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === "validation_error";
const reg = (o: Record<string, unknown>) => ({ email: "a@example.com", password: "0123456789", name: "Ann", ...o });

test("register accepts passwords of exactly 10 and 1,024 characters", () => {
  parse(RegisterBody, reg({ password: "x".repeat(10) }));
  parse(RegisterBody, reg({ password: "x".repeat(1024) }));
});

test("register rejects passwords of 9 and 1,025 characters", () => {
  assert.throws(() => parse(RegisterBody, reg({ password: "x".repeat(9) })), is400);
  assert.throws(() => parse(RegisterBody, reg({ password: "x".repeat(1025) })), is400);
});

test("password length counts characters, not UTF-16 units", () => {
  assert.throws(() => parse(RegisterBody, reg({ password: "😀".repeat(9) })), is400);
  parse(RegisterBody, reg({ password: "😀".repeat(10) }));
});

test("login's stored-password bound agrees with registration's on every length and plane", () => {
  const registers = (password: string): boolean => {
    try {
      parse(RegisterBody, reg({ password }));
      return true;
    } catch {
      return false;
    }
  };
  for (const unit of ["x", "\u00e9", "\u{1F600}"]) {
    for (const n of [10, 1023, 1024, 1025, 2048, 100 * 1024]) {
      const password = unit.repeat(n);
      assert.equal(mayBeStoredPassword(password), registers(password), `${unit} x ${n}`);
    }
  }
  assert.equal(mayBeStoredPassword(`${"\u{1F600}".repeat(1023)}xy`), false);
  assert.equal(mayBeStoredPassword(""), true);
});

test("register rejects a bad email, a blank name, and missing or mistyped fields", () => {
  for (const bad of [
    reg({ email: "not-an-email" }),
    reg({ email: "a b@example.com" }),
    reg({ email: 5 }),
    reg({ name: "" }),
    reg({ name: "   " }),
    reg({ password: 1234567890 }),
    { email: "a@example.com", password: "0123456789" },
  ]) {
    assert.throws(() => parse(RegisterBody, bad), is400, JSON.stringify(bad));
  }
});

test("slugs are 3 to 40 lowercase letters, digits and hyphens", () => {
  for (const ok of ["abc", "a-1", "x".repeat(40), "---", "0rg-2"]) parse(CreateOrgBody, { name: "Org", slug: ok });
  for (const bad of ["ab", "x".repeat(41), "ABC", "a_b", "a b", "ab.c", "café", "abc\n"]) {
    assert.throws(() => parse(CreateOrgBody, { name: "Org", slug: bad }), is400, bad);
  }
});

test("member roles are only owner or staff", () => {
  parse(AddMemberBody, { email: "a@example.com", role: "staff" });
  parse(UpdateMemberBody, { role: "owner" });
  for (const role of ["admin", "Owner", "", null, 1]) {
    assert.throws(() => parse(UpdateMemberBody, { role }), is400);
    assert.throws(() => parse(AddMemberBody, { email: "a@example.com", role }), is400);
  }
});
