import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../../../src/shared/errors.ts";
import {
  assertOrderRefundable,
  countByType,
  idempotencyKey,
  ledgerSummary,
  planRefund,
  refundRequestHash,
  selectTickets,
  uniqueIds,
  type RefundCandidate,
} from "../../../src/modules/money/rules.ts";

const code = (c: string) => (e: unknown) => e instanceof ApiError && e.code === c;
const ticket = (id: string, o: Partial<RefundCandidate> = {}): RefundCandidate => ({ id, ticket_type_id: "tt-a", status: "valid", price_paid_cents: 1000, fee_cents: 0, tax_cents: 0, ...o });

test("Idempotency-Key must be 1 to 255 printable ASCII characters, sent once", () => {
  assert.equal(idempotencyKey("k-1"), "k-1");
  assert.equal(idempotencyKey("x".repeat(255)), "x".repeat(255));
  assert.equal(idempotencyKey(" ~"), " ~");
  for (const bad of [undefined, "", "x".repeat(256), "café", "a\tb", "a\nb", ["a", "b"]]) {
    assert.throws(() => idempotencyKey(bad), code("validation_error"), JSON.stringify(bad));
  }
});

test("the request hash ignores ticket order and repeats but not the order or the set", () => {
  const h = refundRequestHash("o1", ["t1", "t2"]);
  assert.equal(refundRequestHash("o1", ["t2", "t1", "t2"]), h);
  assert.notEqual(refundRequestHash("o2", ["t1", "t2"]), h);
  assert.notEqual(refundRequestHash("o1", ["t1"]), h);
  assert.deepEqual(uniqueIds(["b", "a", "b"]), ["b", "a"]);
});

test("only paid and partially refunded orders get ticket checks; others are invalid_order_state", () => {
  for (const s of ["paid", "partially_refunded"] as const) assert.doesNotThrow(() => assertOrderRefundable(s));
  for (const s of ["pending", "cancelled", "expired", "refunded"] as const) assert.throws(() => assertOrderRefundable(s), code("invalid_order_state"));
});

test("an empty list or a ticket outside the order is 400, before any state check", () => {
  assert.throws(() => selectTickets([], [ticket("t1")]), code("validation_error"));
  assert.throws(() => selectTickets(["t1", "other"], [ticket("t1", { status: "void" })]), code("validation_error"));
  assert.deepEqual(
    selectTickets(["t2", "t1"], [ticket("t1"), ticket("t2")]).map((t) => t.id),
    ["t2", "t1"],
  );
});

test("a void ticket is already_refunded and a checked-in one is ticket_checked_in, first in request order", () => {
  assert.throws(() => planRefund([ticket("t1"), ticket("t2", { status: "void" })]), code("already_refunded"));
  assert.throws(() => planRefund([ticket("t1", { status: "checked_in" }), ticket("t2", { status: "void" })]), code("ticket_checked_in"));
  assert.throws(() => planRefund([ticket("t2", { status: "void" }), ticket("t1", { status: "checked_in" })]), code("already_refunded"));
});

test("C-772 C-773 C-776: each ticket refunds price paid plus tax, never the fee; the amount is their sum", () => {
  const plan = planRefund([
    ticket("t1", { ticket_type_id: "tt-b", price_paid_cents: 500, fee_cents: 100, tax_cents: 78 }),
    ticket("t2", { ticket_type_id: "tt-a", price_paid_cents: 2250, fee_cents: 300, tax_cents: 332 }),
    ticket("t3", { ticket_type_id: "tt-b", price_paid_cents: 500, fee_cents: 100, tax_cents: 78 }),
  ]);
  assert.deepEqual(plan.refundedCents, [578, 2582, 578]);
  assert.equal(plan.amountCents, 3738);
  assert.deepEqual(plan.ticketIds, ["t1", "t2", "t3"]);
  assert.deepEqual(plan.unitsByType, [
    ["tt-a", 1],
    ["tt-b", 2],
  ]);
  assert.equal(planRefund([ticket("free", { price_paid_cents: 0, fee_cents: 0, tax_cents: 0 })]).amountCents, 0);
  assert.deepEqual(countByType([]), []);
});

test("C-778: the summary is gross minus refunded, with fees and tax kept as given", () => {
  assert.deepEqual(ledgerSummary({ gross: 10_000, refunded: 2_500, fees: 600, tax: 1_100 }), {
    gross_cents: 10_000,
    refunded_cents: 2_500,
    net_cents: 7_500,
    fees_cents: 600,
    tax_cents: 1_100,
  });
  assert.deepEqual(ledgerSummary({ gross: 0, refunded: 0, fees: 0, tax: 0 }), { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
});
