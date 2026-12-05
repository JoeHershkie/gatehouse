import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../../../src/shared/errors.ts";
import { classifyCard, effectiveStatus, mergeLines, orderRequestHash, parseIdempotencyKey } from "../../../src/modules/orders/rules.ts";

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
  return "none";
};

test("Idempotency-Key must be 1 to 255 printable ASCII characters", () => {
  assert.equal(parseIdempotencyKey("a"), "a");
  assert.equal(parseIdempotencyKey(" ~ "), " ~ ");
  assert.equal(parseIdempotencyKey("k".repeat(255)), "k".repeat(255));
  for (const bad of [undefined, "", "k".repeat(256), "tab\there", "café", "nl\n", ["a", "b"]]) {
    assert.equal(code(() => parseIdempotencyKey(bad)), "validation_error", JSON.stringify(bad));
  }
});

test("lines merge per ticket type and sort, so split or reordered bodies hash the same", () => {
  const a = mergeLines([
    { ticket_type_id: "b", quantity: 1 },
    { ticket_type_id: "a", quantity: 2 },
    { ticket_type_id: "b", quantity: 2 },
  ]);
  assert.deepEqual(a, [
    { ticket_type_id: "a", quantity: 2 },
    { ticket_type_id: "b", quantity: 3 },
  ]);
  const b = mergeLines([
    { ticket_type_id: "a", quantity: 1 },
    { ticket_type_id: "b", quantity: 3 },
    { ticket_type_id: "a", quantity: 1 },
  ]);
  assert.equal(orderRequestHash("e1", a), orderRequestHash("e1", b));
  assert.notEqual(orderRequestHash("e1", a), orderRequestHash("e2", a));
  assert.notEqual(orderRequestHash("e1", a), orderRequestHash("e1", mergeLines([{ ticket_type_id: "a", quantity: 5 }])));
});

test("cards: one approves, one declines, every other value is invalid_card", () => {
  assert.deepEqual(classifyCard("4242424242424242"), { outcome: "approved", last4: "4242" });
  assert.deepEqual(classifyCard("4000000000000002"), { outcome: "declined", last4: "0002" });
  for (const bad of ["", "4242424242424241", " 4242424242424242", "42424242424242424", 4242424242424242, null, true, {}, ["4242424242424242"]]) {
    assert.equal(code(() => classifyCard(bad)), "invalid_card");
  }
});

test("a pending order past expires_at reads as expired", () => {
  const at = new Date("2027-01-01T00:00:00.000Z");
  assert.equal(effectiveStatus({ status: "pending", expires_at: at }, at.getTime()), "expired");
  assert.equal(effectiveStatus({ status: "pending", expires_at: at }, at.getTime() - 1), "pending");
  assert.equal(effectiveStatus({ status: "paid", expires_at: at }, at.getTime() + 1), "paid");
  assert.equal(effectiveStatus({ status: "paid", expires_at: null }, at.getTime()), "paid");
});
