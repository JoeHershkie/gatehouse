import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, listAll } from "./lib/http.ts";
import { createEvent, createTicketType, email, ledger, register, ticketType, uid, world } from "./lib/fixtures.ts";
import type { Order, Ticket, World } from "./lib/fixtures.ts";
import { csvText, form, importCsv } from "./lib/files.ts";

const attendees = (w: World) => listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);

function sizedCsv(target: number, ttName: string, rows: number): Buffer {
  const emails = Array.from({ length: rows }, () => email("big"));
  const base = Buffer.byteLength(csvText(emails.map((e) => [e, "N", ttName])));
  const extra = target - base;
  const per = Math.floor(extra / rows);
  const last = extra - per * (rows - 1);
  const text = csvText(emails.map((e, i) => [e, `N${"x".repeat(i === rows - 1 ? last : per)}`, ttName]));
  const buf = Buffer.from(text, "utf8");
  assert.equal(buf.length, target, "built file size");
  return buf;
}

describe("CSV attendee import", () => {
  test("C-431 C-432 C-454 C-455 C-456 C-458 C-125 the owner imports valid rows: 200 {imported, errors} with one ticket per row", async () => {
    const w = await world({ tt: { price_cents: 4200, quantity: 10 } });
    const a = email("imp");
    const b = email("imp");
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[a, "Ada Imported", w.tt.name], [b, "Ben Imported", w.tt.name]])));
    assert.equal(res.imported, 2);
    assert.deepEqual(res.errors, []);
    const list = await attendees(w);
    assert.equal(list.length, 2);
    assert.deepEqual(list.map((t) => t.holder_email.toLowerCase()).sort(), [a, b].map((x) => x.toLowerCase()).sort());
    for (const t of list) assert.equal(t.ticket_type_id, w.tt.id);
  });

  test("C-459 C-460 C-462 imported tickets are complimentary: price 0, no order, holder from the row, status valid", async () => {
    const w = await world({ tt: { price_cents: 4200, quantity: 10 } });
    const e = email("comp");
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[e, "Cleo Comp", w.tt.name]])));
    const [t] = await attendees(w);
    assert.ok(t);
    assert.equal(t.price_cents, 0);
    assert.equal(t.order_id, null);
    assert.equal(t.holder_email.toLowerCase(), e.toLowerCase());
    assert.equal(t.holder_name, "Cleo Comp");
    assert.equal(t.status, "valid");
  });

  test("C-461 C-460 an import writes no ledger entry and creates no order", async () => {
    const w = await world({ tt: { price_cents: 4200, quantity: 10 } });
    const holder = await register();
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[holder.email, "Led Ger", w.tt.name], [email(), "Two", w.tt.name]])));
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items, []);
    assert.deepEqual({ gross_cents: l.summary.gross_cents, refunded_cents: l.summary.refunded_cents, net_cents: l.summary.net_cents }, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
    const orgOrders = await listAll<Order>(`/api/orgs/${w.org.id}/orders`, w.owner.token);
    assert.deepEqual(orgOrders, []);
    const mine = await listAll<Order>("/api/me/orders", holder.token);
    assert.deepEqual(mine, []);
  });

  test("C-462 the row's holder sees the imported ticket in GET /api/me/tickets", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const holder = await register();
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[holder.email.toUpperCase(), "Holder Me", w.tt.name]])));
    const mine = await listAll<Ticket>("/api/me/tickets", holder.token);
    const t = mine.find((x) => x.event_id === w.event.id);
    assert.ok(t, "imported ticket is listed for its holder");
    assert.equal(t.price_cents, 0);
  });

  test("C-458 C-273 remaining drops by the number of imported tickets, per ticket type", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { name: `VIP ${uid()}`, quantity: 5 });
    const rows = [
      [email(), "One", w.tt.name],
      [email(), "Two", vip.name],
      [email(), "Three", w.tt.name],
    ];
    expectOk(await importCsv(w.staff.token, w.org.id, w.event.id, csvText(rows)));
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 8);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, vip.id)).remaining, 4);
  });

  test("C-431 C-670 staff can import", async () => {
    const w = await world();
    const res = expectOk(await importCsv(w.staff.token, w.org.id, w.event.id, csvText([[email(), "By Staff", w.tt.name]])));
    assert.equal(res.imported, 1);
  });

  test("C-127 a non-member gets 404 and nothing is imported", async () => {
    const w = await world();
    const csv = csvText([[email(), "Nope", w.tt.name]]);
    expectError(await importCsv(w.buyer.token, w.org.id, w.event.id, csv), 404, "not_found");
    const other = await world();
    expectError(await importCsv(other.owner.token, w.org.id, w.event.id, csv), 404, "not_found");
    expectError(await importCsv(other.owner.token, other.org.id, w.event.id, csv), 404, "not_found");
    assert.deepEqual(await attendees(w), []);
  });

  test("C-463 C-464 C-465 C-466 invalid rows are skipped and reported as {row, reason} counted from 1; valid rows are imported", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const good1 = email("ok");
    const good2 = email("ok");
    const rows = [
      [good1, "Valid One", w.tt.name],
      ["not-an-email", "Bad Email", w.tt.name],
      [good2, "Valid Two", w.tt.name],
      [email(), "", w.tt.name],
      [email(), "Unknown Type", `No such type ${uid()}`],
    ];
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)));
    assert.equal(res.imported, 2);
    assert.ok(Array.isArray(res.errors));
    assert.deepEqual(res.errors.map((e) => e.row).sort((x, y) => x - y), [2, 4, 5]);
    for (const e of res.errors) {
      assert.equal(typeof e.row, "number");
      assert.equal(typeof e.reason, "string");
      assert.ok(e.reason.length > 0, "reason is not empty");
    }
    assert.deepEqual((await attendees(w)).map((t) => t.holder_email.toLowerCase()).sort(), [good1, good2].map((x) => x.toLowerCase()).sort());
  });

  test("C-463 C-465 a row with a missing column is reported as an invalid row", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const text = `email,name,ticket_type\n${email()},Short Row\n${email()},Full Row,${w.tt.name}\n`;
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, text));
    assert.equal(res.imported, 1);
    assert.deepEqual(res.errors.map((e) => e.row), [1]);
  });

  test("C-463 C-555 a NUL byte in a row's email or ticket type makes that row invalid; the file is never a 5xx", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const good = email("ok");
    const rows = [
      [good, "Valid", w.tt.name],
      [`nul\u0000${email()}`, "Nul Email", w.tt.name],
      [email(), "Nul Type", `${w.tt.name}\u0000`],
    ];
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)));
    assert.equal(res.imported, 1);
    assert.deepEqual(res.errors.map((e) => e.row).sort((x, y) => x - y), [2, 3]);
    assert.deepEqual((await attendees(w)).map((t) => t.holder_email.toLowerCase()), [good.toLowerCase()]);
  });

  test("C-555 a NUL byte in a row's name is a row error or stored, never a 5xx", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const res = await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[email(), "Nul\u0000Name", w.tt.name], [email(), "Fine", w.tt.name]]));
    assert.ok(res.status < 500, `${res.req} -> ${res.status} ${res.text.slice(0, 200)}`);
    if (res.status === 200) {
      const body = res.body;
      assert.equal(body.imported + body.errors.length, 2, "each row is imported or reported");
      assert.ok(body.imported >= 1, "the valid row is imported");
    } else {
      expectError(res, 400);
    }
    expectOk(await api("GET", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, { token: w.owner.token }));
  });

  test("C-456 a ticket type name from another event is an invalid row", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const ev2 = await createEvent(w.owner.token, w.org.id);
    const other = await createTicketType(w.owner.token, w.org.id, ev2.id, { name: `Elsewhere ${uid()}` });
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[email(), "Wrong Event", other.name]])));
    assert.equal(res.imported, 0);
    assert.deepEqual(res.errors.map((e) => e.row), [1]);
    assert.equal((await ticketType(w.owner.token, w.org.id, ev2.id, other.id)).remaining, other.quantity);
  });

  test("C-463 C-466 a file of only invalid rows imports nothing and reports every row", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([["bad", "A", w.tt.name], ["also-bad", "B", w.tt.name]])));
    assert.equal(res.imported, 0);
    assert.deepEqual(res.errors.map((e) => e.row).sort(), [1, 2]);
    assert.deepEqual(await attendees(w), []);
  });

  test("C-455 a header-only file imports nothing", async () => {
    const w = await world();
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, "email,name,ticket_type\n"));
    assert.equal(res.imported, 0);
    assert.deepEqual(res.errors, []);
  });

  test("C-454 C-455 a file without the email,name,ticket_type header row is rejected with 400", async () => {
    const w = await world({ tt: { quantity: 10 } });
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, `${email()},No Header,${w.tt.name}\n`), 400, "validation_error");
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, `mail,nom,type\n${email()},Wrong,${w.tt.name}\n`), 400, "validation_error");
    assert.deepEqual(await attendees(w), []);
  });

  test("C-432 a request without a file field is 400", async () => {
    const w = await world();
    const fd = form("upload", csvText([[email(), "X", w.tt.name]]), "a.csv", "text/csv");
    expectError(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees/import`, { token: w.owner.token, raw: fd }), 400);
    expectError(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees/import`, { token: w.owner.token, body: { file: "x" } }), 400);
  });

  test("C-457 UTF-8 names round-trip into the attendee list", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const names = ["Zoë Ünïcode 李", "Đặng Thị Ñandú", "Ωmega Ελληνικά 🎟"];
    const rows = names.map((n) => [email("utf"), n, w.tt.name]);
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)));
    assert.deepEqual((await attendees(w)).map((t) => t.holder_name).sort(), [...names].sort());
  });

  test("C-454 quoted fields with commas and quotes are parsed as CSV", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const name = 'Smith, "Jay" Junior';
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[email(), name, w.tt.name]])));
    assert.deepEqual((await attendees(w)).map((t) => t.holder_name), [name]);
  });

  test("C-467 C-468 C-072 valid rows needing more tickets than remaining reject the whole import with 409 sold_out", async () => {
    const w = await world({ tt: { quantity: 2 } });
    const rows = [0, 1, 2].map((i) => [email(), `Over ${i}`, w.tt.name]);
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)), 409, "sold_out");
    assert.deepEqual(await attendees(w), []);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 2);
  });

  test("C-467 C-468 one over-subscribed type rejects the rows for every other type too", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const small = await createTicketType(w.owner.token, w.org.id, w.event.id, { name: `Small ${uid()}`, quantity: 1 });
    const rows = [
      [email(), "Fits", w.tt.name],
      [email(), "Small 1", small.name],
      [email(), "Small 2", small.name],
    ];
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)), 409, "sold_out");
    assert.deepEqual(await attendees(w), []);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 10);
  });

  test("C-467 valid rows needing exactly remaining are imported; invalid rows do not count", async () => {
    const w = await world({ tt: { quantity: 2 } });
    const rows = [
      [email(), "Exact 1", w.tt.name],
      ["broken", "Invalid", w.tt.name],
      [email(), "Exact 2", w.tt.name],
    ];
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)));
    assert.equal(res.imported, 2);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[email(), "One More", w.tt.name]])), 409, "sold_out");
  });

  test("C-467 C-273 tickets held by pending orders count against remaining for an import", async () => {
    const w = await world({ tt: { quantity: 3 } });
    expectOk(
      await api("POST", `/api/events/${w.event.id}/orders`, {
        token: w.buyer.token,
        idem: `k-${uid()}`,
        body: { items: [{ ticket_type_id: w.tt.id, quantity: 2 }] },
      }),
      201,
    );
    const rows = [0, 1].map((i) => [email(), `Held ${i}`, w.tt.name]);
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)), 409, "sold_out");
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows.slice(0, 1))));
  });

  test("C-470 1,000 data rows are accepted", async () => {
    const w = await world({ tt: { quantity: 1000 } });
    const rows = Array.from({ length: 1000 }, (_, i) => [email("k"), `Row ${i}`, w.tt.name]);
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)));
    assert.equal(res.imported, 1000);
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 0);
  });

  test("C-470 C-082 1,001 data rows return 413 payload_too_large and import nothing", async () => {
    const w = await world({ tt: { quantity: 2000 } });
    const rows = Array.from({ length: 1001 }, (_, i) => [email("k"), `Row ${i}`, w.tt.name]);
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)), 413, "payload_too_large");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 2000);
  });

  test("C-469 a file of exactly 1,048,576 bytes is not rejected as too large", async () => {
    const w = await world({ tt: { quantity: 1000 } });
    const res = await importCsv(w.owner.token, w.org.id, w.event.id, sizedCsv(1_048_576, w.tt.name, 100));
    const body = expectOk(res);
    assert.equal(body.imported + body.errors.length, 100);
  });

  test("C-469 C-082 a file of 1,048,577 bytes returns 413 payload_too_large and imports nothing", async () => {
    const w = await world({ tt: { quantity: 1000 } });
    expectError(await importCsv(w.owner.token, w.org.id, w.event.id, sizedCsv(1_048_577, w.tt.name, 100)), 413, "payload_too_large");
    assert.deepEqual(await attendees(w), []);
  });

  test("C-431 importing twice issues tickets twice (no dedupe is stated)", async () => {
    const w = await world({ tt: { quantity: 10 } });
    const csv = csvText([[email(), "Twice", w.tt.name]]);
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csv));
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csv));
    assert.equal((await attendees(w)).length, 2);
  });
});
