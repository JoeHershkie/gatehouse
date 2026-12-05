import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, buildCompTicket, buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one } from "../../../src/shared/db.ts";
import { newTicketCode } from "../../../src/shared/ids.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
const config = { ...loadConfig(), logLevel: "silent" };
let app: FastifyInstance;

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, await loadModules());
});
after(async () => {
  await app.close();
  await db.end();
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

function multipart(content: string) {
  const boundary = `----door${Math.random().toString(16).slice(2)}`;
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="guests.csv"\r\nContent-Type: text/csv\r\n\r\n`;
  return { payload: Buffer.from(`${head}${content}\r\n--${boundary}--\r\n`), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function scene() {
  const owner = await buildUser(db);
  const staff = await buildUser(db);
  const org = await buildOrg(db, owner);
  await addMember(db, org.id, staff.id, "staff");
  const event = await buildEvent(db, org.id);
  const ga = await buildTicketType(db, event.id, { name: "GA", quantity: 10 });
  const stalls = await buildTicketType(db, event.id, { name: "Stalls", quantity: 2 });
  await db.query("UPDATE ticket_types SET seated = true WHERE id = $1", [stalls.id]);
  await db.query("INSERT INTO seats (ticket_type_id, label) VALUES ($1, 'A1'), ($1, 'A2')", [stalls.id]);
  const seated = await buildCompTicket(db, stalls, org.id, { name: "Sid", email: "sid@x.test" });
  await db.query("UPDATE tickets SET seat = 'A1', price_paid_cents = 2000, fee_cents = 150, tax_cents = 200 WHERE id = $1", [seated.id]);
  const plain = await buildCompTicket(db, ga, org.id, { name: "Gus", email: "gus@x.test" });
  return { org, event, ga, stalls, seated, plain, staffToken: await issueToken(db, staff.id) };
}

type TicketOut = Record<string, unknown> & { id: string };
type ImportOut = { imported: number; errors: { row: number; reason: string }[] };

async function importCsv(s: Awaited<ReturnType<typeof scene>>, content: string) {
  const body = multipart(content);
  return app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees/import`,
    headers: { ...auth(s.staffToken), "content-type": body.contentType },
    payload: body.payload,
  });
}

test("check-in response carries the ticket's seat and money fields (C-825)", async () => {
  const s = await scene();
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`,
    headers: auth(s.staffToken),
    payload: { code: s.seated.code },
  });
  assert.equal(res.statusCode, 200, res.body);
  const t = res.json<{ ticket: TicketOut }>().ticket;
  assert.equal(t.seat, "A1");
  assert.equal(t.code, s.seated.code);
  assert.equal(t.price_paid_cents, 2000);
  assert.equal(t.fee_cents, 150);
  assert.equal(t.tax_cents, 200);
  assert.equal(t.refunded_cents, 0);
  assert.equal(t.transfer_count, 0);
});

test("attendee list items carry seat (null when unseated), money and transfer fields, never the code (C-826)", async () => {
  const s = await scene();
  const res = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees`, headers: auth(s.staffToken) });
  assert.equal(res.statusCode, 200, res.body);
  const items = res.json<{ items: TicketOut[] }>().items;
  assert.deepEqual(
    items.map((i) => [i.id, i.seat]),
    [
      [s.seated.id, "A1"],
      [s.plain.id, null],
    ],
  );
  const [first] = items;
  assert.equal(first?.price_paid_cents, 2000);
  assert.equal(first?.fee_cents, 150);
  assert.equal(first?.tax_cents, 200);
  assert.equal(first?.refunded_cents, 0);
  assert.equal(first?.transfer_count, 0);
  for (const i of items) assert.equal("code" in i, false);
});

test("export has the seat column after ticket_type, empty for an unseated ticket (C-827)", async () => {
  const s = await scene();
  const res = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees.csv`, headers: auth(s.staffToken) });
  assert.equal(res.statusCode, 200);
  const lines = res.body.trim().split("\n");
  assert.equal(lines[0], '"ticket_id","email","name","ticket_type","seat","status","checked_in_at"');
  assert.equal(lines[1], `"${s.seated.id}","sid@x.test","Sid","Stalls","A1","valid",""`);
  assert.equal(lines[2], `"${s.plain.id}","gus@x.test","Gus","GA","","valid",""`);
});

test("attendee list and export show the current holder after a transfer, and the old code is 404 (C-848, C-859, C-860)", async () => {
  const s = await scene();
  const oldCode = s.plain.code;
  await db.query("UPDATE tickets SET holder_email = 'new@x.test', holder_name = 'Nia', code = $2, transfer_count = 1 WHERE id = $1", [
    s.plain.id,
    newTicketCode(),
  ]);
  const list = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees?q=nia`, headers: auth(s.staffToken) });
  const items = list.json<{ items: TicketOut[] }>().items;
  assert.deepEqual(
    items.map((i) => [i.id, i.holder_email, i.holder_name, i.transfer_count]),
    [[s.plain.id, "new@x.test", "Nia", 1]],
  );
  const csv = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees.csv`, headers: auth(s.staffToken) });
  assert.ok(csv.body.includes(`"${s.plain.id}","new@x.test","Nia","GA","","valid",""`), csv.body);
  assert.equal(csv.body.includes("gus@x.test"), false);
  const stale = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`,
    headers: auth(s.staffToken),
    payload: { code: oldCode },
  });
  assert.equal(stale.statusCode, 404);
  assert.equal(stale.json<{ error: { code: string } }>().error.code, "not_found");
  const status = await one<{ status: string }>(db, "SELECT status FROM tickets WHERE id = $1", [s.plain.id]);
  assert.equal(status?.status, "valid");
});

test("import reports rows for a seated ticket type in errors and issues the rest (C-823)", async () => {
  const s = await scene();
  const res = await importCsv(s, "email,name,ticket_type\na@x.test,Ada,Stalls\nb@x.test,Bea,GA\n");
  assert.equal(res.statusCode, 200, res.body);
  const out = res.json<ImportOut>();
  assert.equal(out.imported, 1);
  assert.deepEqual(
    out.errors.map((e) => e.row),
    [1],
  );
  const stalls = await one<{ n: number; issued: number }>(
    db,
    "SELECT (SELECT count(*)::int FROM tickets WHERE ticket_type_id = $1) AS n, issued FROM ticket_types WHERE id = $1",
    [s.stalls.id],
  );
  assert.deepEqual(stalls, { n: 1, issued: 1 });
});

test("an imported comp ticket costs nothing even when the type has a price and fee and the event a tax rate (C-771)", async () => {
  const s = await scene();
  await db.query("UPDATE ticket_types SET fee_cents = 300, price_cents = 5000 WHERE id = $1", [s.ga.id]);
  await db.query("UPDATE events SET tax_rate_bps = 2000 WHERE id = $1", [s.event.id]);
  const res = await importCsv(s, "email,name,ticket_type\nc@x.test,Cy,GA\n");
  assert.equal(res.statusCode, 200, res.body);
  const comp = await one(
    db,
    `SELECT price_cents::int, price_paid_cents::int, fee_cents::int, tax_cents::int, refunded_cents::int, seat, order_id
       FROM tickets WHERE event_id = $1 AND holder_email = 'c@x.test'`,
    [s.event.id],
  );
  assert.deepEqual(comp, { price_cents: 0, price_paid_cents: 0, fee_cents: 0, tax_cents: 0, refunded_cents: 0, seat: null, order_id: null });
});
