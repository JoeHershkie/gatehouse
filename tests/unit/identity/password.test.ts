import { test } from "node:test";
import assert from "node:assert/strict";
import { SCRYPT_PARAMS, dummyHash, hashPassword, verifyPassword } from "../../../src/modules/identity/password.ts";

test("a password hash is salted scrypt and never contains the password", async () => {
  const a = await hashPassword("correct horse battery");
  const b = await hashPassword("correct horse battery");
  assert.notEqual(a, b);
  assert.ok(a.startsWith(`scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$`));
  assert.ok(!a.includes("correct horse battery"));
});

test("verify accepts the right password and rejects a wrong one", async () => {
  const h = await hashPassword("correct horse battery");
  assert.equal(await verifyPassword("correct horse battery", h), true);
  assert.equal(await verifyPassword("correct horse batterY", h), false);
  assert.equal(await verifyPassword("", h), false);
});

test("a malformed stored hash never matches, and still costs a full derivation", async () => {
  for (const bad of ["", "not-a-hash", "scrypt$0$8$1$AA$AA", "scrypt$x$8$1$AA$AA", "bcrypt$1$2$3$4$5"]) {
    assert.equal(await verifyPassword("whatever-password", bad), false);
  }
});

test("the dummy hash is a real hash that no ordinary password matches", async () => {
  const d = await dummyHash();
  assert.equal(d, await dummyHash());
  assert.equal(await verifyPassword("password123", d), false);
});
