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
    { ticket_type_id: "a", quantity: 2, seats: null },
    { ticket_type_id: "b", quantity: 3, seats: null },
  ]);
  const b = mergeLines([
    { ticket_type_id: "a", quantity: 1 },
    { ticket_type_id: "b", quantity: 3 },
    { ticket_type_id: "a", quantity: 1 },
  ]);
  assert.equal(orderRequestHash("e1", a, null), orderRequestHash("e1", b, null));
  assert.notEqual(orderRequestHash("e1", a, null), orderRequestHash("e2", a, null));
  assert.notEqual(orderRequestHash("e1", a, null), orderRequestHash("e1", mergeLines([{ ticket_type_id: "a", quantity: 5 }]), null));
});

test("seated lines merge per type, keep the labels in the order sent, and count them as the quantity", () => {
  const merged = mergeLines([
    { ticket_type_id: "s", seats: ["B2", "a1"] },
    { ticket_type_id: "s", seats: ["C3"] },
  ]);
  assert.deepEqual(merged, [{ ticket_type_id: "s", quantity: 3, seats: ["B2", "a1", "C3"] }]);
});

test("a line needs exactly one of quantity or seats, one type never mixes them, and a seat appears once ignoring case", () => {
  const bad: Parameters<typeof mergeLines>[0][] = [
    [{ ticket_type_id: "s" }],
    [{ ticket_type_id: "s", quantity: 1, seats: ["A1"] }],
    [{ ticket_type_id: "s", seats: ["A1"] }, { ticket_type_id: "s", quantity: 1 }],
    [{ ticket_type_id: "s", seats: ["A1", "a1"] }],
    [{ ticket_type_id: "s", seats: ["A1"] }, { ticket_type_id: "s", seats: ["A1"] }],
  ];
  for (const lines of bad) assert.equal(code(() => mergeLines(lines)), "validation_error", JSON.stringify(lines));
});

test("the request hash ignores seat order and case and the promo code's case, and sees an added or different code", () => {
  const seats = (labels: string[]) => mergeLines([{ ticket_type_id: "s", seats: labels }]);
  assert.equal(orderRequestHash("e", seats(["A1", "B2"]), null), orderRequestHash("e", seats(["b2", "a1"]), null));
  assert.notEqual(orderRequestHash("e", seats(["A1"]), null), orderRequestHash("e", seats(["A2"]), null));
  const plain = mergeLines([{ ticket_type_id: "t", quantity: 1 }]);
  assert.equal(orderRequestHash("e", plain, "summer"), orderRequestHash("e", plain, "SUMMER"));
  assert.notEqual(orderRequestHash("e", plain, null), orderRequestHash("e", plain, "SUMMER"));
  assert.notEqual(orderRequestHash("e", plain, "SUMMER"), orderRequestHash("e", plain, "WINTER"));
  assert.notEqual(orderRequestHash("e", plain, null), orderRequestHash("e", mergeLines([{ ticket_type_id: "t", seats: ["A1"] }]), null));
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

test("10,000 lines merge and hash in linear time", () => {
  const started = performance.now();
  const plain = mergeLines(Array.from({ length: 10_000 }, (_, i) => ({ ticket_type_id: `t${i % 50}`, quantity: 1 })));
  const seated = mergeLines(Array.from({ length: 10_000 }, (_, i) => ({ ticket_type_id: "s", seats: [`L${i}`] })));
  orderRequestHash("e", plain, null);
  orderRequestHash("e", seated, "CODE");
  assert.equal(plain.length, 50);
  assert.equal(plain.reduce((n, l) => n + l.quantity, 0), 10_000);
  assert.equal(seated[0]?.quantity, 10_000);
  assert.ok(performance.now() - started < 1000);
});
