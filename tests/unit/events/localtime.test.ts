import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../../../src/shared/errors.ts";
import { instantsFor, isKnownZone, parseWallClock, resolveEventTimes } from "../../../src/modules/events/localtime.ts";

const code = (c: string) => (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === c;
const utc = (zone: string, local: string) => resolveEventTimes(zone, local, "9999-12-31T23:59").startsAt.toISOString();

test("ordinary wall-clock times resolve with the zone's offset", () => {
  assert.equal(utc("America/Toronto", "2027-03-13T10:00"), "2027-03-13T15:00:00.000Z");
  assert.equal(utc("America/Toronto", "2027-07-01T10:00"), "2027-07-01T14:00:00.000Z");
  assert.equal(utc("Europe/London", "2027-01-15T18:30"), "2027-01-15T18:30:00.000Z");
  assert.equal(utc("Europe/London", "2027-07-15T18:30"), "2027-07-15T17:30:00.000Z");
  assert.equal(utc("UTC", "2027-03-14T02:30"), "2027-03-14T02:30:00.000Z");
});

test("a time skipped by the Toronto spring-forward is 400 invalid_local_time", () => {
  assert.throws(() => utc("America/Toronto", "2027-03-14T02:30"), code("invalid_local_time"));
  assert.throws(() => utc("America/Toronto", "2027-03-14T02:00"), code("invalid_local_time"));
  assert.throws(() => utc("America/Toronto", "2027-03-14T02:59"), code("invalid_local_time"));
  assert.equal(utc("America/Toronto", "2027-03-14T01:59"), "2027-03-14T06:59:00.000Z");
  assert.equal(utc("America/Toronto", "2027-03-14T03:00"), "2027-03-14T07:00:00.000Z");
});

test("a time skipped by the London spring-forward is 400 invalid_local_time", () => {
  assert.throws(() => utc("Europe/London", "2027-03-28T01:30"), code("invalid_local_time"));
  assert.throws(() => utc("Europe/London", "2027-03-28T01:00"), code("invalid_local_time"));
  assert.equal(utc("Europe/London", "2027-03-28T00:59"), "2027-03-28T00:59:00.000Z");
  assert.equal(utc("Europe/London", "2027-03-28T02:00"), "2027-03-28T01:00:00.000Z");
});

test("a repeated Toronto fall-back time resolves to the earlier (EDT) instant", () => {
  assert.deepEqual(
    instantsFor(parseWallClock("2027-11-07T01:30"), "America/Toronto").map((ms) => new Date(ms).toISOString()),
    ["2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z"],
  );
  assert.equal(utc("America/Toronto", "2027-11-07T01:30"), "2027-11-07T05:30:00.000Z");
  assert.equal(utc("America/Toronto", "2027-11-07T01:00"), "2027-11-07T05:00:00.000Z");
  assert.equal(utc("America/Toronto", "2027-11-07T02:00"), "2027-11-07T07:00:00.000Z");
});

test("a repeated London fall-back time resolves to the earlier (BST) instant", () => {
  assert.equal(utc("Europe/London", "2027-10-31T01:30"), "2027-10-31T00:30:00.000Z");
  assert.equal(utc("Europe/London", "2027-10-31T01:00"), "2027-10-31T00:00:00.000Z");
  assert.equal(utc("Europe/London", "2027-10-31T02:00"), "2027-10-31T02:00:00.000Z");
});

test("southern-hemisphere, half-hour and whole-day transitions", () => {
  assert.throws(() => utc("Australia/Sydney", "2027-10-03T02:30"), code("invalid_local_time"));
  assert.equal(utc("Australia/Sydney", "2027-04-04T02:30"), "2027-04-03T15:30:00.000Z");
  assert.throws(() => utc("Australia/Lord_Howe", "2027-10-03T02:15"), code("invalid_local_time"));
  assert.equal(utc("Australia/Lord_Howe", "2027-04-04T01:45"), "2027-04-03T14:45:00.000Z");
  assert.throws(() => utc("Pacific/Apia", "2011-12-30T12:00"), code("invalid_local_time"));
});

test("an overlap that makes the end land before the start is 400", () => {
  assert.throws(() => resolveEventTimes("America/Toronto", "2027-11-07T01:30", "2027-11-07T01:15"), code("validation_error"));
  assert.doesNotThrow(() => resolveEventTimes("America/Toronto", "2027-11-07T01:30", "2027-11-07T01:45"));
});

test("ends_at must be strictly after starts_at", () => {
  assert.throws(() => resolveEventTimes("UTC", "2027-05-01T10:00", "2027-05-01T10:00"), code("validation_error"));
  assert.throws(() => resolveEventTimes("UTC", "2027-05-01T10:00", "2027-05-01T09:00"), code("validation_error"));
  const t = resolveEventTimes("America/Toronto", "2027-05-01T10:00", "2027-05-01T12:00");
  assert.deepEqual(
    { ...t, startsAt: t.startsAt.toISOString(), endsAt: t.endsAt.toISOString() },
    {
      timezone: "America/Toronto",
      startsAtLocal: "2027-05-01T10:00",
      endsAtLocal: "2027-05-01T12:00",
      startsAt: "2027-05-01T14:00:00.000Z",
      endsAt: "2027-05-01T16:00:00.000Z",
    },
  );
});

test("only IANA zone names are accepted", () => {
  for (const z of ["America/Toronto", "Europe/London", "UTC", "Etc/GMT+5", "America/Argentina/Buenos_Aires"]) assert.ok(isKnownZone(z), z);
  for (const z of ["Mars/Olympus", "", "+03:00", "-0500", "Not a zone", "America/", "/UTC", "America//Toronto"]) assert.ok(!isKnownZone(z), z);
  assert.throws(() => resolveEventTimes("Mars/Olympus", "2027-05-01T10:00", "2027-05-01T12:00"), code("validation_error"));
});

test("local times must be YYYY-MM-DDTHH:mm wall-clock values on a real date", () => {
  assert.deepEqual(parseWallClock("2027-03-14T10:00"), { year: 2027, month: 3, day: 14, hour: 10, minute: 0 });
  assert.deepEqual(parseWallClock("2027-03-14T10:00:00"), { year: 2027, month: 3, day: 14, hour: 10, minute: 0 });
  for (const bad of [
    "2027-03-14T10:00Z",
    "2027-03-14T10:00:00Z",
    "2027-03-14T10:00-05:00",
    "2027-03-14T10:00:30",
    "2027-03-14 10:00",
    "2027-03-14",
    "2027-02-29T10:00",
    "2027-13-01T10:00",
    "2027-04-31T10:00",
    "2027-03-14T24:00",
    "2027-03-14T10:60",
    "0000-01-01T00:00",
    "not a date",
  ]) {
    assert.throws(() => parseWallClock(bad), code("validation_error"), bad);
  }
  assert.deepEqual(parseWallClock("2028-02-29T00:00"), { year: 2028, month: 2, day: 29, hour: 0, minute: 0 });
});

test("resolved local times are echoed in the canonical minute format", () => {
  const t = resolveEventTimes("Europe/London", "2027-06-01T19:00:00", "2027-06-01T22:00");
  assert.equal(t.startsAtLocal, "2027-06-01T19:00");
});
