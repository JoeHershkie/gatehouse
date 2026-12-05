import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { createOrg, eventBody, register } from "../lib/fixtures.ts";
import type { Event } from "../lib/fixtures.ts";

async function org(): Promise<{ token: string; orgId: string }> {
  const a = await register();
  return { token: a.token, orgId: (await createOrg(a.token)).id };
}

function post(o: { token: string; orgId: string }, timezone: string, start: string, end: string): Promise<Res<{ event: Event }>> {
  return api<{ event: Event }>("POST", `/api/orgs/${o.orgId}/events`, { token: o.token, body: eventBody({ timezone, starts_at_local: start, ends_at_local: end }) });
}

function sameInstant(actual: string, expected: string, what: string): void {
  expectIso(actual, what);
  assert.equal(Date.parse(actual), Date.parse(expected), `${what}: expected ${expected}, got ${actual}`);
}

describe("time zone edges beyond Toronto", { concurrency: true }, () => {
  test("C-241 C-245 zones with quarter-hour offsets and the inverted Etc/GMT signs convert to the right UTC instant", async () => {
    const o = await org();
    const cases: [string, string, string][] = [
      ["Asia/Kathmandu", "2031-06-01T10:00", "2031-06-01T04:15:00Z"],
      ["Pacific/Chatham", "2031-06-01T10:00", "2031-05-31T21:15:00Z"],
      ["Etc/GMT+5", "2031-06-01T10:00", "2031-06-01T15:00:00Z"],
      ["Etc/GMT-14", "2031-06-01T10:00", "2031-05-31T20:00:00Z"],
      ["UTC", "2031-06-01T10:00", "2031-06-01T10:00:00Z"],
    ];
    for (const [zone, local, utc] of cases) {
      const ev = expectOk(await post(o, zone, local, "2031-06-02T23:00"), 201).event;
      assert.equal(ev.timezone, zone);
      assert.equal(ev.starts_at_local, local);
      sameInstant(ev.starts_at, utc, `${zone} ${local}`);
    }
  });

  test("C-246 C-057 southern-hemisphere and half-hour DST gaps are 400 invalid_local_time; the first valid minute after each is accepted", async () => {
    const o = await org();
    const gaps: [string, string, string, string][] = [
      ["Australia/Sydney", "2031-10-05T02:30", "2031-10-05T03:00", "2031-10-04T16:00:00Z"],
      ["Australia/Lord_Howe", "2031-10-05T02:15", "2031-10-05T02:30", "2031-10-04T15:30:00Z"],
      ["America/Santiago", "2031-09-07T00:30", "2031-09-07T01:00", "2031-09-07T04:00:00Z"],
      ["Europe/Dublin", "2031-03-30T01:30", "2031-03-30T02:00", "2031-03-30T01:00:00Z"],
    ];
    for (const [zone, missing, after, utc] of gaps) {
      expectError(await post(o, zone, missing, "2031-12-01T10:00"), 400, "invalid_local_time");
      const ev = expectOk(await post(o, zone, after, "2031-12-01T10:00"), 201).event;
      sameInstant(ev.starts_at, utc, `${zone} ${after}`);
    }
  });

  test("C-248 southern-hemisphere and half-hour fall-backs resolve a repeated time to the earlier occurrence", async () => {
    const o = await org();
    const folds: [string, string, string][] = [
      ["Australia/Sydney", "2031-04-06T02:30", "2031-04-05T15:30:00Z"],
      ["Australia/Lord_Howe", "2031-04-06T01:45", "2031-04-05T14:45:00Z"],
      ["America/Santiago", "2031-04-05T23:30", "2031-04-06T02:30:00Z"],
    ];
    for (const [zone, local, utc] of folds) {
      const ev = expectOk(await post(o, zone, local, "2031-12-01T10:00"), 201).event;
      sameInstant(ev.starts_at, utc, `${zone} ${local} (earlier occurrence)`);
    }
  });

  test("C-249 C-248 in the repeated hour an end earlier in wall-clock than the start is 400, even though a later occurrence would fit", async () => {
    const o = await org();
    expectError(await post(o, "America/Toronto", "2027-11-07T01:30", "2027-11-07T01:15"), 400, "validation_error");
    const ok = expectOk(await post(o, "America/Toronto", "2027-11-07T01:15", "2027-11-07T01:45"), 201).event;
    sameInstant(ok.starts_at, "2027-11-07T05:15:00Z", "start, earlier occurrence");
    sameInstant(ok.ends_at, "2027-11-07T05:45:00Z", "end, earlier occurrence");
  });

  test("C-243 calendar dates that do not exist and out-of-range clock values are 400", async () => {
    const o = await org();
    for (const bad of ["2027-02-29T10:00", "2031-04-31T10:00", "2031-13-01T10:00", "2031-06-01T24:00", "2031-06-01T10:60", "2031-00-10T10:00"]) {
      const res = await post(o, "America/Toronto", bad, "2031-12-31T10:00");
      assert.equal(res.status, 400, `${bad}: ${res.status} ${res.text.slice(0, 200)}`);
      expectError(res, 400);
    }
    const leap = expectOk(await post(o, "America/Toronto", "2028-02-29T10:00", "2028-02-29T12:00"), 201).event;
    sameInstant(leap.starts_at, "2028-02-29T15:00:00Z", "a real leap day");
  });
});
