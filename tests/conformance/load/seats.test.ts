import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { expectError, listAll } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { payReq, register } from "../lib/fixtures.ts";
import type { Account, OrderBody, Ticket } from "../lib/fixtures.ts";
import { no5xx } from "../lib/orders.ts";
import { labels, seatOrderReq, seatedType, seatedWorld, statuses } from "../lib/seats.ts";

async function buyers(n: number): Promise<Account[]> {
  const out: Account[] = [];
  for (let i = 0; i < n; i += 25) out.push(...(await Promise.all(Array.from({ length: Math.min(25, n - i) }, () => register()))));
  return out;
}

function winners(results: Res<OrderBody>[]): Res<OrderBody>[] {
  for (const r of results) {
    assert.ok(r.status === 201 || r.status === 409, `every request gets a normal answer: ${r.req} -> ${r.status} ${r.text}`);
    if (r.status === 409) expectError(r, 409, "seat_unavailable");
  }
  return results.filter((r) => r.status === 201);
}

describe("seats under concurrency", () => {
  test("C-819 C-820 C-821 C-872 30 buyers asking for one seat at once: exactly one holds it, the rest get 409 seat_unavailable", async () => {
    const w = await seatedWorld(["A1", "A2"]);
    const people = await buyers(30);
    const results = await Promise.all(people.map((p) => seatOrderReq(p.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["A1"] }])));
    no5xx(results);
    assert.equal(winners(results).length, 1);
    const s = await statuses(w.event.id, w.seated.id);
    assert.deepEqual([s.A1, s.A2], ["held", "available"]);
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 1);
  });

  test("C-819 C-820 C-821 C-813 overlapping seat requests at once: no seat is held or sold twice and every request is 201 or 409", async () => {
    const seats = labels(8, "R");
    const w = await seatedWorld(seats);
    const people = await buyers(40);
    const asked = people.map((_, i) => {
      const pick = [i % 8, (i + 1) % 8, (i + 3) % 8].map((n) => seats[n] as string);
      return i % 2 ? pick.slice(0, 2) : pick;
    });
    const results = await Promise.all(people.map((p, i) => seatOrderReq(p.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: asked[i] }])));
    no5xx(results);
    const ok = winners(results);
    assert.ok(ok.length >= 1, "some request wins");
    const owners = new Map<string, number>();
    results.forEach((r, i) => {
      if (r.status !== 201) return;
      for (const label of asked[i] ?? []) {
        assert.ok(!owners.has(label), `seat ${label} went to orders ${String(owners.get(label))} and ${i}`);
        owners.set(label, i);
      }
    });
    const s = await statuses(w.event.id, w.seated.id);
    for (const label of seats) assert.equal(s[label], owners.has(label) ? "held" : "available", `seat ${label}`);
    const paid = await Promise.all(ok.map((r) => payReq(people[results.indexOf(r)]?.token ?? "", r.body.order.id)));
    no5xx(paid);
    for (const p of paid) assert.equal(p.status, 200, `${p.req} -> ${p.status} ${p.text}`);
    const attendees = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.owner.token);
    const sold = attendees.filter((t) => t.ticket_type_id === w.seated.id).map((t) => t.seat);
    assert.equal(new Set(sold).size, sold.length, `a seat was sold twice: ${sold.join(",")}`);
    assert.equal(sold.length, owners.size);
  });

  test("C-819 C-820 C-821 two buyers racing for the same two seats in opposite order never deadlock: one wins, one gets 409", async () => {
    for (let round = 0; round < 10; round++) {
      const w = await seatedWorld(["A1", "A2"]);
      const [x, y] = await buyers(2);
      assert.ok(x && y);
      const results = await Promise.all([
        seatOrderReq(x.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["A1", "A2"] }]),
        seatOrderReq(y.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["A2", "A1"] }]),
      ]);
      no5xx(results);
      assert.equal(winners(results).length, 1, `round ${round}`);
    }
  });
});
