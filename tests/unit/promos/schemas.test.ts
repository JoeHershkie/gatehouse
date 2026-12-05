import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../../../src/shared/errors.ts";
import { parse } from "../../../src/shared/validate.ts";
import { CreatePromoBody, editableOnly, PatchPromoBody, requirePercentRange, requireWindow, uniqueIds } from "../../../src/modules/promos/schemas.ts";
import { normalizePromoCode, promoCovers } from "../../../src/modules/promos/redeem.ts";

const is400 = (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === "validation_error";
const base = { code: "SUMMER-25", discount_type: "percent", discount_value: 25 };

test("create needs code, discount_type and discount_value; the rest is optional", () => {
  assert.doesNotThrow(() => parse(CreatePromoBody, base));
  for (const key of ["code", "discount_type", "discount_value"] as const) {
    const body: Record<string, unknown> = { ...base };
    delete body[key];
    assert.throws(() => parse(CreatePromoBody, body), is400, key);
  }
});

test("code is 4 to 32 letters, digits and hyphens", () => {
  for (const code of ["ABCD", "a-b-", "x".repeat(32), "1234", "Mixed-Case-9"]) assert.doesNotThrow(() => parse(CreatePromoBody, { ...base, code }), code);
  for (const code of ["ABC", "x".repeat(33), "SUM MER", "SUM_MER", "ÉTÉ-2026", "CODE\u0000", "", "ABCD\n"]) {
    assert.throws(() => parse(CreatePromoBody, { ...base, code }), is400, JSON.stringify(code));
  }
  assert.throws(() => parse(CreatePromoBody, { ...base, code: 1234 }), is400);
});

test("discount_type is percent or amount", () => {
  assert.doesNotThrow(() => parse(CreatePromoBody, { ...base, discount_type: "amount" }));
  for (const t of ["PERCENT", "fixed", "", null, 1]) assert.throws(() => parse(CreatePromoBody, { ...base, discount_type: t }), is400);
});

test("discount_value is an integer: 1 to 100 for percent, at least 1 for amount", () => {
  for (const v of [0, -1, 1.5, "10", null]) assert.throws(() => parse(CreatePromoBody, { ...base, discount_value: v }), is400, String(v));
  assert.doesNotThrow(() => requirePercentRange({ discount_type: "percent", discount_value: 100 }));
  assert.throws(() => requirePercentRange({ discount_type: "percent", discount_value: 101 }), is400);
  assert.doesNotThrow(() => requirePercentRange({ discount_type: "amount", discount_value: 1_000_000 }));
});

test("max_redemptions is an integer of at least 1, or null", () => {
  assert.doesNotThrow(() => parse(CreatePromoBody, { ...base, max_redemptions: 1 }));
  assert.doesNotThrow(() => parse(CreatePromoBody, { ...base, max_redemptions: null }));
  for (const v of [0, -3, 2.5, "5", 2_147_483_648]) assert.throws(() => parse(CreatePromoBody, { ...base, max_redemptions: v }), is400, String(v));
});

test("ticket_type_ids is a list of ids; duplicates collapse; NUL can never be an id", () => {
  assert.doesNotThrow(() => parse(CreatePromoBody, { ...base, ticket_type_ids: [] }));
  assert.throws(() => parse(CreatePromoBody, { ...base, ticket_type_ids: "a" }), is400);
  assert.throws(() => parse(CreatePromoBody, { ...base, ticket_type_ids: [1] }), is400);
  assert.deepEqual(uniqueIds(["b", "a", "b"]), ["b", "a"]);
  assert.deepEqual(uniqueIds(undefined), []);
  assert.throws(() => uniqueIds(["a\u0000"]), is400);
});

test("ends_at must be after starts_at", () => {
  const t = new Date("2027-01-01T00:00:00Z");
  assert.doesNotThrow(() => requireWindow(t, new Date(t.getTime() + 1)));
  assert.doesNotThrow(() => requireWindow(null, t));
  assert.doesNotThrow(() => requireWindow(t, null));
  assert.throws(() => requireWindow(t, t), is400);
  assert.throws(() => requireWindow(t, new Date(t.getTime() - 1)), is400);
});

test("PATCH takes only max_redemptions, ends_at and active, at least one of them", () => {
  for (const body of [{ active: false }, { max_redemptions: null }, { ends_at: null }, { max_redemptions: 3, ends_at: "2027-01-01T00:00:00Z", active: true }]) {
    assert.doesNotThrow(() => parse(PatchPromoBody, body), JSON.stringify(body));
  }
  for (const body of [{}, { code: "NEWCODE" }, { discount_type: "amount" }, { discount_value: 5 }, { ticket_type_ids: [] }, { starts_at: null }, { active: true, code: "X" }, { active: null }, { max_redemptions: 0 }, []]) {
    assert.throws(() => parse(PatchPromoBody, body), is400, JSON.stringify(body));
  }
});

test("a typed code matches ignoring case; a string that could never be a code matches nothing", () => {
  assert.equal(normalizePromoCode("summer-25"), "SUMMER-25");
  assert.equal(normalizePromoCode("SuMmEr"), "SUMMER");
  for (const s of ["abc", "", "x".repeat(33), "bad code", "ﬀﬀﬀﬀ", "straße", "CODE\u0000"]) assert.equal(normalizePromoCode(s), null, s);
});

test("an empty ticket type list covers every type", () => {
  const promo = { id: "p", code: "CODE", discount: { discount_type: "percent" as const, discount_value: 10 }, ticket_type_ids: [] };
  assert.equal(promoCovers(promo, "any"), true);
  assert.equal(promoCovers({ ...promo, ticket_type_ids: ["a"] }, "a"), true);
  assert.equal(promoCovers({ ...promo, ticket_type_ids: ["a"] }, "b"), false);
});

test("a PATCH with a field that cannot change, or with none, says which fields can", () => {
  const message = (body: unknown) => {
    try {
      editableOnly(body);
      return "accepted";
    } catch (e) {
      assert.ok(is400(e));
      return (e as ApiError).message;
    }
  };
  assert.equal(message({ code: "NEW1" }), "code cannot be changed: only max_redemptions, ends_at and active can");
  assert.equal(message({ active: true, starts_at: null }), "starts_at cannot be changed: only max_redemptions, ends_at and active can");
  assert.equal(message({}), "Send at least one of max_redemptions, ends_at and active");
  assert.equal(message({ active: "no" }), "accepted");
  assert.equal(message([1]), "accepted");
});
