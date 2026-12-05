import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, listAll } from "../lib/http.ts";
import { email, paidOrder, ticketType, world } from "../lib/fixtures.ts";
import type { Ticket } from "../lib/fixtures.ts";
import { csvText, importCsv } from "../lib/files.ts";

describe("check-in and import under concurrency", () => {
  test("C-445 C-444 ten scanners submitting the same code at once: exactly one 200, the rest 409 already_checked_in", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 5 }]);
    await Promise.all(
      o.tickets.map(async (t) => {
        const tokens = Array.from({ length: 10 }, (_, i) => (i % 2 ? w.owner.token : w.staff.token));
        const results = await Promise.all(
          tokens.map((token) => api<{ ticket: Ticket }>("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, { token, body: { code: t.code } })),
        );
        const ok = results.filter((r) => r.status === 200);
        assert.equal(ok.length, 1, `exactly one 200 for ticket ${t.id}, got ${results.map((r) => r.status).join(",")}`);
        for (const r of results.filter((x) => x.status !== 200)) expectError(r, 409, "already_checked_in");
      }),
    );
    const list = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);
    assert.equal(list.filter((t) => t.status === "checked_in").length, 5);
  });

  test("C-467 C-468 C-458 concurrent imports that together exceed remaining never oversell", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const files = Array.from({ length: 6 }, (_, f) => csvText(Array.from({ length: 4 }, (_, i) => [email("conc"), `File ${f} Row ${i}`, w.tt.name])));
    const results = await Promise.all(files.map((csv) => importCsv(w.owner.token, w.org.id, w.event.id, csv)));
    const ok = results.filter((r) => r.status === 200);
    for (const r of results.filter((x) => x.status !== 200)) expectError(r, 409, "sold_out");
    for (const r of ok) assert.equal(r.body.imported, 4);
    assert.equal(ok.length, 2, `exactly two imports of 4 fit in 10, got ${results.map((r) => r.status).join(",")}`);
    const tt = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.equal(tt.remaining, 2);
    const list = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);
    assert.equal(list.length, 8);
  });

  test("C-467 C-468 concurrent imports racing paid orders never oversell", async () => {
    const w = await world({ tt: { quantity: 6, max_per_order: 10 } });
    const imports = Array.from({ length: 4 }, (_, f) => importCsv(w.owner.token, w.org.id, w.event.id, csvText([[email("r"), `Racer ${f}`, w.tt.name], [email("r"), `Racer ${f}b`, w.tt.name]])));
    const orders = Array.from({ length: 4 }, () =>
      api("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: `k-${email()}`, body: { items: [{ ticket_type_id: w.tt.id, quantity: 2 }] } }),
    );
    const results = await Promise.all([...imports, ...orders]);
    for (const r of results) assert.ok(r.status === 200 || r.status === 201 || r.status === 409, `${r.req}: ${r.status} ${r.text}`);
    const granted = results.filter((r) => r.status === 200 || r.status === 201).length * 2;
    assert.equal(granted, 6, `every unit is granted exactly once, granted ${granted}`);
    const tt = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.equal(tt.remaining, 6 - granted);
    assert.ok(tt.remaining >= 0);
    expectOk(await api("GET", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, { token: w.staff.token }));
  });
});
