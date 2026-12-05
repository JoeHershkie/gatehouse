import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { expectError, expectOk } from "./lib/http.ts";
import { createEvent, createOrg, eventBody, register } from "./lib/fixtures.ts";
import type { Account, Org } from "./lib/fixtures.ts";
import { patchEvent, postEvent, sameInstant } from "./lib/events.ts";

async function owner(): Promise<{ a: Account; org: Org }> {
  const a = await register();
  return { a, org: await createOrg(a.token) };
}

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

describe("time zones", () => {
  test("C-241 IANA zone names are accepted and echoed", async () => {
    const { a, org } = await owner();
    for (const tz of ["America/Toronto", "Europe/London", "Asia/Kolkata", "Australia/Sydney", "UTC"]) {
      const ev = expectOk(await postEvent(a.token, org.id, eventBody({ timezone: tz })), 201).event;
      assert.equal(ev.timezone, tz);
    }
  });

  test("C-242 an unknown zone is 400 validation_error", async () => {
    const { a, org } = await owner();
    for (const tz of ["Mars/Olympus_Mons", "America/Atlantis", "", "Not a zone", "+05:00"]) {
      expectError(await postEvent(a.token, org.id, eventBody({ timezone: tz })), 400, "validation_error");
    }
    for (const tz of [5, null, ["America/Toronto"]]) {
      expectError(await postEvent(a.token, org.id, eventBody({ timezone: tz })), 400, "validation_error");
    }
  });

  test("C-242 PATCH to an unknown zone is 400 validation_error and changes nothing", async () => {
    const { a, org } = await owner();
    const ev = await createEvent(a.token, org.id);
    expectError(await patchEvent(a.token, org.id, ev.id, { timezone: "Nowhere/Special" }), 400, "validation_error");
    const again = expectOk(await patchEvent(a.token, org.id, ev.id, {})).event;
    assert.equal(again.timezone, ev.timezone);
  });

  test("C-243 C-244 local times are wall-clock values with no offset, echoed as YYYY-MM-DDTHH:mm", async () => {
    const { a, org } = await owner();
    const ev = expectOk(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-03-14T10:00", ends_at_local: "2027-03-14T12:30" })),
      201,
    ).event;
    assert.match(ev.starts_at_local, LOCAL);
    assert.match(ev.ends_at_local, LOCAL);
    assert.equal(ev.starts_at_local, "2027-03-14T10:00");
    assert.equal(ev.ends_at_local, "2027-03-14T12:30");
  });

  test("C-243 a malformed local time is 400 validation_error", async () => {
    const { a, org } = await owner();
    for (const bad of ["not-a-date", "2027-13-01T10:00", "2027-02-30T10:00", "2027-03-14 10:00:00 later", "10:00", "2027-03-14T25:00"]) {
      expectError(await postEvent(a.token, org.id, eventBody({ starts_at_local: bad, ends_at_local: "2027-12-31T10:00" })), 400, "validation_error");
    }
  });

  test("C-245 starts_at and ends_at are the UTC instants of the local times", async () => {
    const { a, org } = await owner();
    const cases: [string, string, string, string, string][] = [
      ["America/Toronto", "2027-03-14T10:00", "2027-03-14T14:00:00Z", "2027-03-14T12:30", "2027-03-14T16:30:00Z"],
      ["America/Toronto", "2027-03-13T10:00", "2027-03-13T15:00:00Z", "2027-03-13T23:00", "2027-03-14T04:00:00Z"],
      ["Asia/Kolkata", "2027-01-01T10:00", "2027-01-01T04:30:00Z", "2027-01-01T11:00", "2027-01-01T05:30:00Z"],
      ["Europe/London", "2027-07-01T09:00", "2027-07-01T08:00:00Z", "2027-07-01T18:00", "2027-07-01T17:00:00Z"],
      ["UTC", "2027-07-01T09:00", "2027-07-01T09:00:00Z", "2027-07-02T00:00", "2027-07-02T00:00:00Z"],
    ];
    for (const [tz, sl, su, el, eu] of cases) {
      const ev = expectOk(await postEvent(a.token, org.id, eventBody({ timezone: tz, starts_at_local: sl, ends_at_local: el })), 201).event;
      sameInstant(ev.starts_at, su, `${tz} ${sl} starts_at`);
      sameInstant(ev.ends_at, eu, `${tz} ${el} ends_at`);
      assert.equal(ev.starts_at_local, sl);
      assert.equal(ev.ends_at_local, el);
    }
  });

  test("C-245 C-250 changing the zone keeps the wall-clock times and moves the UTC instants", async () => {
    const { a, org } = await owner();
    const ev = await createEvent(a.token, org.id, { timezone: "America/Toronto", starts_at_local: "2027-07-01T10:00", ends_at_local: "2027-07-01T12:00" });
    sameInstant(ev.starts_at, "2027-07-01T14:00:00Z", "starts_at before");
    const moved = expectOk(await patchEvent(a.token, org.id, ev.id, { timezone: "Asia/Kolkata" })).event;
    assert.equal(moved.starts_at_local, "2027-07-01T10:00");
    sameInstant(moved.starts_at, "2027-07-01T04:30:00Z", "starts_at after");
    sameInstant(moved.ends_at, "2027-07-01T06:30:00Z", "ends_at after");
  });

  test("C-245 C-250 PATCH of a local time updates its UTC instant", async () => {
    const { a, org } = await owner();
    const ev = await createEvent(a.token, org.id, { timezone: "America/Toronto", starts_at_local: "2027-07-01T10:00", ends_at_local: "2027-07-01T12:00" });
    const moved = expectOk(await patchEvent(a.token, org.id, ev.id, { starts_at_local: "2027-07-01T08:15" })).event;
    sameInstant(moved.starts_at, "2027-07-01T12:15:00Z", "starts_at");
    sameInstant(moved.ends_at, "2027-07-01T16:00:00Z", "ends_at unchanged");
  });
});

describe("daylight saving transitions", () => {
  test("C-246 C-247 C-057 2027-03-14T02:30 in Toronto does not exist and is 400 invalid_local_time", async () => {
    const { a, org } = await owner();
    expectError(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-03-14T02:30", ends_at_local: "2027-03-14T05:00" })),
      400,
      "invalid_local_time",
    );
  });

  test("C-246 every minute of the skipped hour is invalid: 02:00 and 02:59", async () => {
    const { a, org } = await owner();
    for (const t of ["2027-03-14T02:00", "2027-03-14T02:59"]) {
      expectError(
        await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: t, ends_at_local: "2027-03-14T06:00" })),
        400,
        "invalid_local_time",
      );
    }
  });

  test("C-246 the minutes around the gap are valid: 01:59 EST and 03:00 EDT", async () => {
    const { a, org } = await owner();
    const before = expectOk(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-03-14T01:59", ends_at_local: "2027-03-14T03:00" })),
      201,
    ).event;
    sameInstant(before.starts_at, "2027-03-14T06:59:00Z", "01:59 EST");
    sameInstant(before.ends_at, "2027-03-14T07:00:00Z", "03:00 EDT");
  });

  test("C-246 a nonexistent ends_at_local is 400 invalid_local_time", async () => {
    const { a, org } = await owner();
    expectError(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-03-14T00:00", ends_at_local: "2027-03-14T02:15" })),
      400,
      "invalid_local_time",
    );
  });

  test("C-246 the gap applies in other zones: Europe/London 2027-03-28T01:30", async () => {
    const { a, org } = await owner();
    expectError(
      await postEvent(a.token, org.id, eventBody({ timezone: "Europe/London", starts_at_local: "2027-03-28T01:30", ends_at_local: "2027-03-28T05:00" })),
      400,
      "invalid_local_time",
    );
  });

  test("C-246 a PATCH to a nonexistent local time is 400 invalid_local_time and changes nothing", async () => {
    const { a, org } = await owner();
    const ev = await createEvent(a.token, org.id, { timezone: "America/Toronto", starts_at_local: "2027-03-13T22:00", ends_at_local: "2027-03-14T06:00" });
    expectError(await patchEvent(a.token, org.id, ev.id, { starts_at_local: "2027-03-14T02:30" }), 400, "invalid_local_time");
    const read = expectOk(await patchEvent(a.token, org.id, ev.id, {})).event;
    assert.equal(read.starts_at_local, "2027-03-13T22:00");
  });

  test("C-246 a zone change that makes a stored local time nonexistent is 400 invalid_local_time", async () => {
    const { a, org } = await owner();
    const ev = await createEvent(a.token, org.id, { timezone: "UTC", starts_at_local: "2027-03-14T02:30", ends_at_local: "2027-03-14T06:00" });
    expectError(await patchEvent(a.token, org.id, ev.id, { timezone: "America/Toronto" }), 400, "invalid_local_time");
  });

  test("C-248 a repeated local time at fall back resolves to the earlier occurrence", async () => {
    const { a, org } = await owner();
    const ev = expectOk(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-11-07T01:30", ends_at_local: "2027-11-07T03:00" })),
      201,
    ).event;
    sameInstant(ev.starts_at, "2027-11-07T05:30:00Z", "01:30 resolves to EDT");
    sameInstant(ev.ends_at, "2027-11-07T08:00:00Z", "03:00 EST");
    assert.equal(ev.starts_at_local, "2027-11-07T01:30");
  });

  test("C-248 the edges of the repeated hour: 01:00 and 01:59 are EDT, 02:00 is EST", async () => {
    const { a, org } = await owner();
    const ev = expectOk(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-11-07T01:00", ends_at_local: "2027-11-07T01:59" })),
      201,
    ).event;
    sameInstant(ev.starts_at, "2027-11-07T05:00:00Z", "01:00");
    sameInstant(ev.ends_at, "2027-11-07T05:59:00Z", "01:59");
    const later = expectOk(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-11-07T00:59", ends_at_local: "2027-11-07T02:00" })),
      201,
    ).event;
    sameInstant(later.starts_at, "2027-11-07T04:59:00Z", "00:59");
    sameInstant(later.ends_at, "2027-11-07T07:00:00Z", "02:00");
  });

  test("C-248 C-249 an event inside the repeated hour whose end is later in wall-clock is valid", async () => {
    const { a, org } = await owner();
    const ev = expectOk(
      await postEvent(a.token, org.id, eventBody({ timezone: "America/Toronto", starts_at_local: "2027-11-07T01:10", ends_at_local: "2027-11-07T01:20" })),
      201,
    ).event;
    sameInstant(ev.starts_at, "2027-11-07T05:10:00Z", "starts");
    sameInstant(ev.ends_at, "2027-11-07T05:20:00Z", "ends");
  });
});

describe("start and end order", () => {
  test("C-249 ends_at equal to starts_at is 400 validation_error", async () => {
    const { a, org } = await owner();
    expectError(await postEvent(a.token, org.id, eventBody({ starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T19:00" })), 400, "validation_error");
  });

  test("C-249 ends_at before starts_at is 400 validation_error", async () => {
    const { a, org } = await owner();
    expectError(await postEvent(a.token, org.id, eventBody({ starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T18:59" })), 400, "validation_error");
    expectError(await postEvent(a.token, org.id, eventBody({ starts_at_local: "2031-06-02T00:00", ends_at_local: "2031-06-01T23:00" })), 400, "validation_error");
  });

  test("C-249 ends_at one minute after starts_at is accepted", async () => {
    const { a, org } = await owner();
    const ev = expectOk(await postEvent(a.token, org.id, eventBody({ starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T19:01" })), 201).event;
    assert.equal(Date.parse(ev.ends_at) - Date.parse(ev.starts_at), 60_000);
  });

  test("C-566 a PATCH that moves ends_at to or before starts_at is 400 and changes nothing", async () => {
    const { a, org } = await owner();
    const ev = await createEvent(a.token, org.id, { starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T23:00" });
    expectError(await patchEvent(a.token, org.id, ev.id, { ends_at_local: "2031-06-01T18:00" }), 400, "validation_error");
    expectError(await patchEvent(a.token, org.id, ev.id, { ends_at_local: "2031-06-01T19:00" }), 400, "validation_error");
    expectError(await patchEvent(a.token, org.id, ev.id, { starts_at_local: "2031-06-02T00:00" }), 400, "validation_error");
    const read = expectOk(await patchEvent(a.token, org.id, ev.id, {})).event;
    assert.equal(read.starts_at_local, "2031-06-01T19:00");
    assert.equal(read.ends_at_local, "2031-06-01T23:00");
  });

  test("C-566 a PATCH moving both times together stays valid", async () => {
    const { a, org } = await owner();
    const ev = await createEvent(a.token, org.id, { starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T23:00" });
    const moved = expectOk(await patchEvent(a.token, org.id, ev.id, { starts_at_local: "2031-06-03T19:00", ends_at_local: "2031-06-03T20:00" })).event;
    assert.equal(moved.starts_at_local, "2031-06-03T19:00");
  });
});
