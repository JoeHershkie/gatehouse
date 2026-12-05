import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus } from "./lib/http.ts";
import { createEvent, createTicketType, email, paidOrder, publish, refundReq, register, world } from "./lib/fixtures.ts";
import type { World } from "./lib/fixtures.ts";
import { csvText, importCsv, parseCsv } from "./lib/files.ts";

const HEADER = ["ticket_id", "email", "name", "ticket_type", "seat", "status", "checked_in_at"];
const DANGEROUS = ["=", "+", "-", "@", "\t", "\r"];

async function exportCsv(w: World, token = w.staff.token, eventId = w.event.id) {
  return api("GET", `/api/orgs/${w.org.id}/events/${eventId}/attendees.csv`, { token });
}

function rowsOf(text: string): string[][] {
  return parseCsv(text).filter((r) => !(r.length === 1 && r[0] === ""));
}

describe("CSV attendee export", () => {
  test("C-434 C-827 C-125 the owner gets 200 text/csv with the stated header row, seat after ticket_type", async () => {
    const w = await world();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const res = await exportCsv(w, w.owner.token);
    expectStatus(res, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/csv/);
    const rows = rowsOf(res.text);
    assert.deepEqual(rows[0], HEADER);
    assert.equal(rows.length, 2);
  });

  test("C-434 C-670 C-827 staff can export", async () => {
    const w = await world();
    const res = await exportCsv(w, w.staff.token);
    expectStatus(res, 200);
    assert.deepEqual(rowsOf(res.text)[0], HEADER);
  });

  test("C-127 a non-member gets 404 for the export", async () => {
    const w = await world();
    expectError(await exportCsv(w, w.buyer.token), 404, "not_found");
    const other = await world();
    expectError(await exportCsv(w, other.owner.token), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${other.org.id}/events/${w.event.id}/attendees.csv`, { token: other.owner.token }), 404, "not_found");
  });

  test("C-827 C-472 C-826 every ticket of the event in every status is exported with its columns, seat empty for unseated tickets", async () => {
    const w = await world({ tt: { quantity: 20 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const [checked, voided, valid] = o.tickets;
    assert.ok(checked && voided && valid);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, { token: w.staff.token, body: { code: checked.code } }));
    expectOk(await refundReq(w.owner.token, w.org.id, o.order.id, [voided.id]), 201);
    const imported = email("csv");
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[imported, "Imported Guest", w.tt.name]])));
    const ev2 = await createEvent(w.owner.token, w.org.id);
    const tt2 = await createTicketType(w.owner.token, w.org.id, ev2.id);
    await publish(w.owner.token, w.org.id, ev2.id);
    await paidOrder(w.buyer.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);

    const rows = rowsOf((await exportCsv(w)).text);
    assert.deepEqual(rows[0], HEADER);
    const data = rows.slice(1).map((r) => Object.fromEntries(HEADER.map((h, i) => [h, r[i] ?? ""])));
    assert.equal(data.length, 4, "the three bought tickets and the imported one, nothing from the other event");
    const byId = new Map(data.map((d) => [d.ticket_id, d]));
    assert.equal(byId.get(checked.id)?.status, "checked_in");
    assert.ok((byId.get(checked.id)?.checked_in_at ?? "").length > 0, "checked_in_at is filled for a checked-in ticket");
    assert.ok(!Number.isNaN(Date.parse(byId.get(checked.id)?.checked_in_at ?? "")), "checked_in_at is a timestamp");
    assert.equal(byId.get(voided.id)?.status, "void");
    assert.equal(byId.get(valid.id)?.status, "valid");
    assert.equal(byId.get(valid.id)?.checked_in_at, "");
    for (const t of [checked, voided, valid]) {
      const d = byId.get(t.id);
      assert.equal((d?.email ?? "").toLowerCase(), w.buyer.email.toLowerCase());
      assert.equal(d?.name, w.buyer.name);
      assert.equal(d?.ticket_type, w.tt.name);
      assert.equal(d?.seat, "");
    }
    const imp = data.find((d) => (d.email ?? "").toLowerCase() === imported.toLowerCase());
    assert.equal(imp?.name, "Imported Guest");
    assert.equal(imp?.status, "valid");
  });

  test("C-472 C-827 an event with no tickets exports only the header", async () => {
    const w = await world();
    const rows = rowsOf((await exportCsv(w)).text);
    assert.deepEqual(rows, [HEADER]);
  });

  test("C-472 C-275 after the event is cancelled every ticket is exported as void", async () => {
    const w = await world();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    const all = rowsOf((await exportCsv(w)).text);
    const status = (all[0] ?? []).indexOf("status");
    assert.ok(status >= 0, "the header has a status column");
    const rows = all.slice(1);
    assert.equal(rows.length, 2);
    for (const r of rows) assert.equal(r[status], "void");
  });

  test("C-473 names that start with a formula character are neutralised in every cell", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const names = ["=HYPERLINK(\"http://evil.example\",\"x\")", "+SUM(1,2)", "-2+3", "@cmd|' /C calc'!A0", "=1+2", "\t=1+2"];
    for (const name of names) {
      const buyer = await register({ name });
      await paidOrder(buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    }
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(names.slice(0, 5).map((n) => [email("f"), n, w.tt.name]))));
    const rows = rowsOf((await exportCsv(w)).text);
    assert.equal(rows.length, 1 + names.length + 5);
    for (const row of rows.slice(1)) {
      for (const cell of row) {
        assert.ok(!DANGEROUS.some((c) => cell.startsWith(c)), `cell ${JSON.stringify(cell)} would be read as a formula`);
      }
    }
  });

  test("C-473 a formula behind leading spaces, a line break or a full-width sign is neutralised too", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const names = ["  =1+2", " +SUM(1,2)", "\n=1+2", "\r\n@cmd", "＝1+2", "＋1", "－1", "＠cmd"];
    const sent: string[] = [];
    for (const name of names) {
      const res = await api("POST", "/api/auth/register", { body: { email: email("fw"), password: "long-enough-pw", name } });
      if (res.status !== 201) continue;
      const token = (res.body as { token: string }).token;
      await paidOrder(token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
      sent.push(name);
    }
    const imp = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(names.map((n) => [email("fi"), n, w.tt.name]))));
    assert.ok(sent.length + imp.imported > 0, "at least one such name reached the attendee list");
    const rows = rowsOf((await exportCsv(w)).text).slice(1);
    assert.equal(rows.length, sent.length + imp.imported);
    const formula = ["=", "+", "-", "@", "＝", "＋", "－", "＠"];
    for (const row of rows) {
      for (const cell of row) {
        let i = 0;
        while (i < cell.length && (cell.charCodeAt(i) <= 0x20 || cell.charCodeAt(i) === 0x3000 || /\s/.test(cell.charAt(i)))) i++;
        const rest = cell.slice(i);
        assert.ok(!formula.some((c) => rest.startsWith(c)), `cell ${JSON.stringify(cell)} would be read as a formula`);
      }
    }
  });

  test("C-473 a ticket type name starting with = is neutralised too", async () => {
    const w = await world({ tt: { name: "=cmd()", quantity: 5 } });
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const rows = rowsOf((await exportCsv(w)).text).slice(1);
    assert.equal(rows.length, 1);
    for (const cell of rows[0] ?? []) assert.ok(!DANGEROUS.some((c) => cell.startsWith(c)), `cell ${JSON.stringify(cell)}`);
  });

  test("C-827 names with commas and quotes survive as one cell", async () => {
    const w = await world({ tt: { quantity: 5 } });
    const name = 'Doe, "Jane" Junior';
    const buyer = await register({ name });
    await paidOrder(buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const rows = rowsOf((await exportCsv(w)).text);
    assert.equal(rows.length, 2);
    assert.equal(rows[1]?.length, HEADER.length);
    assert.equal(rows[1]?.[2], name);
  });
});
