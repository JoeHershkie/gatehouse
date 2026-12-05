import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_SEATS_PER_TYPE, SEAT_LABEL } from "../../../src/modules/seats/hold.ts";

test("seat labels are 1 to 10 letters, digits and hyphens", () => {
  for (const ok of ["A12", "BAL-3", "a", "1234567890", "-", "x-Y-9"]) assert.ok(SEAT_LABEL.test(ok), ok);
  for (const bad of ["", "12345678901", "A 1", "A_1", "Á1", "A1\n", "\nA1", "A1\u0000", "A.1", "Ａ1"]) assert.ok(!SEAT_LABEL.test(bad), JSON.stringify(bad));
});

test("a seated ticket type has at most 5,000 seats", () => {
  assert.equal(MAX_SEATS_PER_TYPE, 5000);
});
