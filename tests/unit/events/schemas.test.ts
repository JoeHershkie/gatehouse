import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../../../src/shared/errors.ts";
import { parse } from "../../../src/shared/validate.ts";
import {
  CreateEventBody,
  CreateTicketTypeBody,
  PatchEventBody,
  PatchTicketTypeBody,
  parseUtcTimestamp,
  requireSalesWindow,
} from "../../../src/modules/events/schemas.ts";

const is400 = (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === "validation_error";
const event = { title: "Show", description: "d", timezone: "UTC", starts_at_local: "2027-01-01T10:00", ends_at_local: "2027-01-01T11:00" };
const tt = { name: "GA", price_cents: 0, quantity: 1 };

test("event create needs title, timezone and both local times; description may be omitted", () => {
  assert.doesNotThrow(() => parse(CreateEventBody, event));
  assert.doesNotThrow(() => parse(CreateEventBody, { ...event, description: undefined }));
  for (const k of ["title", "timezone", "starts_at_local", "ends_at_local"] as const) {
    assert.throws(() => parse(CreateEventBody, { ...event, [k]: undefined }), is400, k);
    assert.throws(() => parse(CreateEventBody, { ...event, [k]: 5 }), is400, k);
  }
  assert.throws(() => parse(CreateEventBody, { ...event, title: "" }), is400);
  assert.throws(() => parse(CreateEventBody, { ...event, title: "   " }), is400);
  assert.throws(() => parse(CreateEventBody, { ...event, title: "x".repeat(201) }), is400);
  assert.throws(() => parse(CreateEventBody, { ...event, description: null }), is400);
  assert.throws(() => parse(CreateEventBody, { ...event, description: "x".repeat(10_001) }), is400);
});

test("event patch accepts any subset, but not nulls, wrong types or a non-object body", () => {
  assert.doesNotThrow(() => parse(PatchEventBody, {}));
  assert.doesNotThrow(() => parse(PatchEventBody, { title: "New", extra: 1 }));
  assert.throws(() => parse(PatchEventBody, { title: null }), is400);
  assert.throws(() => parse(PatchEventBody, { timezone: 1 }), is400);
  assert.throws(() => parse(PatchEventBody, []), is400);
  assert.throws(() => parse(PatchEventBody, null), is400);
  assert.throws(() => parse(PatchEventBody, "title"), is400);
});

test("ticket type ranges: price 0..100,000,000, quantity 1..1,000,000, max_per_order 1..1,000, integers only", () => {
  assert.doesNotThrow(() => parse(CreateTicketTypeBody, { ...tt, price_cents: 100_000_000, quantity: 1_000_000, max_per_order: 1000 }));
  assert.doesNotThrow(() => parse(CreateTicketTypeBody, { ...tt, max_per_order: 1 }));
  for (const bad of [
    { price_cents: -1 },
    { price_cents: 100_000_001 },
    { price_cents: 1.5 },
    { price_cents: "100" },
    { quantity: 0 },
    { quantity: 1_000_001 },
    { quantity: "1" },
    { max_per_order: 0 },
    { max_per_order: 1001 },
    { max_per_order: null },
    { name: "" },
    { name: 7 },
    { sales_start: 5 },
  ]) {
    assert.throws(() => parse(CreateTicketTypeBody, { ...tt, ...bad }), is400, JSON.stringify(bad));
  }
  for (const k of ["name", "price_cents", "quantity"] as const) assert.throws(() => parse(CreateTicketTypeBody, { ...tt, [k]: undefined }), is400, k);
  assert.doesNotThrow(() => parse(PatchTicketTypeBody, { sales_end: null }));
  assert.throws(() => parse(PatchTicketTypeBody, { quantity: 0 }), is400);
});

test("sales timestamps are ISO 8601 instants, normalised to UTC; null and absent pass through", () => {
  assert.equal(parseUtcTimestamp("s", "2027-03-14T14:00:00.000Z")?.toISOString(), "2027-03-14T14:00:00.000Z");
  assert.equal(parseUtcTimestamp("s", "2027-03-14T14:00:00Z")?.toISOString(), "2027-03-14T14:00:00.000Z");
  assert.equal(parseUtcTimestamp("s", "2027-03-14T14:00Z")?.toISOString(), "2027-03-14T14:00:00.000Z");
  assert.equal(parseUtcTimestamp("s", "2027-03-14T10:00:00-04:00")?.toISOString(), "2027-03-14T14:00:00.000Z");
  assert.equal(parseUtcTimestamp("s", "2027-03-14T14:00:00.123456Z")?.toISOString(), "2027-03-14T14:00:00.123Z");
  assert.equal(parseUtcTimestamp("s", "2027-03-14T14:00:00")?.toISOString(), "2027-03-14T14:00:00.000Z");
  assert.equal(parseUtcTimestamp("s", null), null);
  assert.equal(parseUtcTimestamp("s", undefined), undefined);
  for (const bad of ["", "tomorrow", "2027-03-14", "2027-02-30T10:00:00Z", "2027-03-14T25:00:00Z", "1700000000", "2027-03-14T14:00:00+0500x"]) {
    assert.throws(() => parseUtcTimestamp("s", bad), is400, bad);
  }
});

test("a sales window must end after it starts", () => {
  const a = new Date("2027-01-01T00:00:00Z");
  const b = new Date("2027-01-02T00:00:00Z");
  assert.doesNotThrow(() => requireSalesWindow(a, b));
  assert.doesNotThrow(() => requireSalesWindow(null, b));
  assert.doesNotThrow(() => requireSalesWindow(a, null));
  assert.throws(() => requireSalesWindow(b, a), is400);
  assert.throws(() => requireSalesWindow(a, a), is400);
});
