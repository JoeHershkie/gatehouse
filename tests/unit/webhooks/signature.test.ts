import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { newWebhookSecret, signatureFor, signedHeaders } from "../../../src/modules/webhooks/signature.ts";

test("the signature is sha256= and the hex HMAC-SHA256 of timestamp.body keyed with the secret", () => {
  const body = '{"id":"e1","type":"order.paid"}';
  const expected = createHmac("sha256", "s3cret").update(`1700000000.${body}`).digest("hex");
  assert.equal(signatureFor("s3cret", 1700000000, body), `sha256=${expected}`);
});

test("a known vector matches", () => {
  assert.equal(
    signatureFor("key", 1, "{}"),
    `sha256=${createHmac("sha256", Buffer.from("key")).update(Buffer.from("1.{}")).digest("hex")}`,
  );
  assert.match(signatureFor("key", 1, "{}"), /^sha256=[0-9a-f]{64}$/);
});

test("the signature changes with the secret, the timestamp and the body", () => {
  const base = signatureFor("a", 10, "x");
  assert.notEqual(signatureFor("b", 10, "x"), base);
  assert.notEqual(signatureFor("a", 11, "x"), base);
  assert.notEqual(signatureFor("a", 10, "y"), base);
});

test("the body is signed as UTF-8 bytes", () => {
  const body = '{"name":"Zoë 🎟"}';
  const expected = createHmac("sha256", "k").update(Buffer.from(`5.${body}`, "utf8")).digest("hex");
  assert.equal(signatureFor("k", 5, body), `sha256=${expected}`);
});

test("signed headers carry the Unix-seconds timestamp and the signature", () => {
  const h = signedHeaders("k", 1700000123, "{}");
  assert.equal(h["X-Gatehouse-Timestamp"], "1700000123");
  assert.equal(h["X-Gatehouse-Signature"], signatureFor("k", 1700000123, "{}"));
});

test("secrets are long, random and distinct", () => {
  const a = newWebhookSecret();
  const b = newWebhookSecret();
  assert.notEqual(a, b);
  assert.ok(a.length >= 40);
});
