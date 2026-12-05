import { test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseCsv } from "csv-parse/sync";
import { ApiError } from "../../../src/shared/errors.ts";
import { EXPORT_COLUMNS, IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, exportCell, exportCsv, parseImport } from "../../../src/modules/door/csv.ts";

const csv = (text: string) => Buffer.from(text, "utf8");
const code = (status: number, c: string) => (e: unknown) => e instanceof ApiError && e.status === status && e.code === c;

test("every export cell is quoted and inner quotes are doubled", () => {
  assert.equal(exportCell("Ada"), '"Ada"');
  assert.equal(exportCell('say "hi"'), '"say ""hi"""');
  assert.equal(exportCell(""), '""');
  assert.equal(exportCell("a,b\nc"), '"a,b\nc"');
});

test("export cells that start a formula are prefixed with an apostrophe", () => {
  for (const lead of ["=", "+", "-", "@", "\t", "\r"]) {
    assert.equal(exportCell(`${lead}HYPERLINK("http://x")`), `"'${lead}HYPERLINK(""http://x"")"`);
  }
  assert.equal(exportCell("a=1"), '"a=1"');
  assert.equal(exportCell(" Ada"), '" Ada"');
});

test("a formula behind leading whitespace or a line feed, or written with full-width signs, is neutralised too", () => {
  for (const value of ["\n=cmd|' /C calc'!A0", " =HYPERLINK(\"http://x\")", "\t =1", "\u00a0=1", "\u3000+1", "\uff1d1+1", "\uff20SUM(A1)"]) {
    assert.ok(exportCell(value).startsWith(`"'`), JSON.stringify(value));
  }
});

test("the export has the spec's header and round-trips through a CSV parser", () => {
  const text = exportCsv([{ ticket_id: "t1", email: "a@x.test", name: "=cmd|' /C calc'!A0", ticket_type: "GA", seat: "B7", status: "valid", checked_in_at: "" }]);
  const rows = parseCsv(text);
  assert.deepEqual(rows[0], [...EXPORT_COLUMNS]);
  assert.deepEqual(rows[0], ["ticket_id", "email", "name", "ticket_type", "seat", "status", "checked_in_at"]);
  assert.deepEqual(rows[1], ["t1", "a@x.test", "'=cmd|' /C calc'!A0", "GA", "B7", "valid", ""]);
});

test("import parses valid rows and reports invalid ones by data row number from 1", () => {
  const parsed = parseImport(
    csv("email,name,ticket_type\na@x.test,Ada,GA\nnot-an-email,Bob,GA\nc@x.test,,GA\nd@x.test,Dee,\ne@x.test,Eve,GA,extra\n"),
  );
  assert.deepEqual(parsed.rows, [{ row: 1, email: "a@x.test", name: "Ada", ticketType: "GA" }]);
  assert.deepEqual(
    parsed.errors.map((e) => e.row),
    [2, 3, 4, 5],
  );
  for (const e of parsed.errors) assert.equal(typeof e.reason, "string");
});

test("import accepts a BOM, CRLF, quoted fields and any column order", () => {
  const parsed = parseImport(csv('﻿name,ticket_type,email\r\n"Smith, Jo",VIP,jo@x.test\r\n'));
  assert.deepEqual(parsed.rows, [{ row: 1, email: "jo@x.test", name: "Smith, Jo", ticketType: "VIP" }]);
  assert.deepEqual(parsed.errors, []);
});

test("import keeps non-ASCII names", () => {
  assert.equal(parseImport(csv("email,name,ticket_type\nz@x.test,Zoë Ünal 李,GA\n")).rows[0]?.name, "Zoë Ünal 李");
});

test("import rejects a missing or wrong header, invalid UTF-8 and broken CSV with 400", () => {
  const is400 = code(400, "validation_error");
  assert.throws(() => parseImport(csv("")), is400);
  assert.throws(() => parseImport(csv("a@x.test,Ada,GA\n")), is400);
  assert.throws(() => parseImport(csv("email,name\na@x.test,Ada\n")), is400);
  assert.throws(() => parseImport(Buffer.from([0x65, 0x6d, 0x61, 0x69, 0x6c, 0xff, 0xfe, 0x0a])), is400);
  assert.throws(() => parseImport(csv('email,name,ticket_type\n"a@x.test,Ada,GA\n')), is400);
});

test("import allows exactly the row and byte limits and refuses more with 413", () => {
  const rows = (n: number) => "email,name,ticket_type\n" + Array.from({ length: n }, (_, i) => `u${i}@x.test,U${i},GA`).join("\n");
  assert.equal(parseImport(csv(rows(IMPORT_MAX_ROWS))).rows.length, IMPORT_MAX_ROWS);
  assert.throws(() => parseImport(csv(rows(IMPORT_MAX_ROWS + 1))), code(413, "payload_too_large"));
  assert.throws(() => parseImport(Buffer.alloc(IMPORT_MAX_BYTES + 1, 0x61)), code(413, "payload_too_large"));
});

test("import reports a row with a NUL character in any cell and keeps the others", () => {
  const parsed = parseImport(csv("email,name,ticket_type,note\na@x.test,Ada,GA,\nb@x.test,Bo,GA,x\u0000y\nc@x.test,C\u0000,GA,\n"));
  assert.deepEqual(parsed.rows, [{ row: 1, email: "a@x.test", name: "Ada", ticketType: "GA" }]);
  assert.deepEqual(
    parsed.errors.map((e) => e.row),
    [2, 3],
  );
});
