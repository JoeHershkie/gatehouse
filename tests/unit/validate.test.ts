import { test } from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { INVALID_JSON, UNSUPPORTED_BODY, parse } from "../../src/shared/validate.ts";
import { ApiError } from "../../src/shared/errors.ts";

const S = Type.Object({ name: Type.String({ minLength: 1 }), n: Type.Integer({ minimum: 1 }) });
const is400 = (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === "validation_error";

test("parse accepts valid bodies and ignores unknown fields", () => {
  assert.deepEqual(parse(S, { name: "a", n: 1, extra: true }), { name: "a", n: 1, extra: true });
});

test("parse rejects wrong types without coercion, bad JSON and non-JSON bodies with 400", () => {
  assert.throws(() => parse(S, { name: "a", n: "1" }), is400);
  assert.throws(() => parse(S, INVALID_JSON), is400);
  assert.throws(() => parse(S, UNSUPPORTED_BODY), is400);
  assert.throws(() => parse(S, undefined), is400);
  assert.throws(() => parse(S, [1]), is400);
});
