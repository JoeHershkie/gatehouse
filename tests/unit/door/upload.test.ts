import { test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyRequest } from "fastify";
import { ApiError } from "../../../src/shared/errors.ts";
import { readUpload } from "../../../src/modules/door/upload.ts";

function fakeRequest(part: { fieldname: string; bytes: Buffer; truncated: boolean } | undefined): FastifyRequest {
  const req = {
    isMultipart: () => true,
    file: () =>
      Promise.resolve(part && { fieldname: part.fieldname, file: { truncated: part.truncated }, toBuffer: () => Promise.resolve(part.bytes) }),
  };
  return req as unknown as FastifyRequest;
}

const is = (status: number, code: string) => (e: unknown) => e instanceof ApiError && e.status === status && e.code === code;

test("a file the parser truncated at the limit is 413, even when reading it raised no error", async () => {
  await assert.rejects(readUpload(fakeRequest({ fieldname: "file", bytes: Buffer.alloc(10), truncated: true }), 10), is(413, "payload_too_large"));
});

test("a complete file is returned as read", async () => {
  const bytes = Buffer.from("abc");
  assert.deepEqual(await readUpload(fakeRequest({ fieldname: "file", bytes, truncated: false }), 10), bytes);
});

test("no file part, or a file under another field name, is 400", async () => {
  await assert.rejects(readUpload(fakeRequest(undefined), 10), is(400, "validation_error"));
  await assert.rejects(readUpload(fakeRequest({ fieldname: "image", bytes: Buffer.from("x"), truncated: false }), 10), is(400, "validation_error"));
});
