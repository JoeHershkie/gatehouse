import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, buildCompTicket, buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one } from "../../../src/shared/db.ts";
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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);

function multipart(content: Buffer, o: { field?: string; filename?: string; type?: string } = {}) {
  const boundary = `----door${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${o.field ?? "file"}"; filename="${o.filename ?? "upload.bin"}"\r\n` +
      `Content-Type: ${o.type ?? "application/octet-stream"}\r\n\r\n`,
  );
  return { payload: Buffer.concat([head, content, Buffer.from(`\r\n--${boundary}--\r\n`)]), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function scene() {
  const owner = await buildUser(db);
  const staff = await buildUser(db);
  const outsider = await buildUser(db);
  const org = await buildOrg(db, owner);
  await addMember(db, org.id, staff.id, "staff");
  const event = await buildEvent(db, org.id);
  const tt = await buildTicketType(db, event.id, { name: "GA", quantity: 5 });
  return {
    org,
    event,
    tt,
    ownerToken: await issueToken(db, owner.id),
    staffToken: await issueToken(db, staff.id),
    outsiderToken: await issueToken(db, outsider.id),
  };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
type ErrorBody = { error: { code: string } };

test("check-in admits a valid ticket once, then 409 already_checked_in; void is 409 ticket_void", async () => {
  const s = await scene();
  const t = await buildCompTicket(db, s.tt, s.org.id);
  const url = `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`;
  const first = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: t.code } });
  assert.equal(first.statusCode, 200);
  const ticket = first.json<{ ticket: { id: string; status: string; checked_in_at: string; code: string } }>().ticket;
  assert.equal(ticket.id, t.id);
  assert.equal(ticket.status, "checked_in");
  assert.match(ticket.checked_in_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const again = await app.inject({ method: "POST", url, headers: auth(s.ownerToken), payload: { code: t.code } });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json<ErrorBody>().error.code, "already_checked_in");

  const v = await buildCompTicket(db, s.tt, s.org.id);
  await db.query("UPDATE tickets SET status = 'void' WHERE id = $1", [v.id]);
  const voided = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: v.code } });
  assert.equal(voided.statusCode, 409);
  assert.equal(voided.json<ErrorBody>().error.code, "ticket_void");
});

test("two simultaneous check-ins of one code give exactly one 200", async () => {
  const s = await scene();
  const t = await buildCompTicket(db, s.tt, s.org.id);
  const url = `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`;
  const results = await Promise.all(
    Array.from({ length: 8 }, () => app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: t.code } })),
  );
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409, 409, 409, 409, 409, 409, 409]);
});

test("check-in: unknown code and another event's ticket are 404; non-member 404; bad body 400 after 404", async () => {
  const s = await scene();
  const other = await buildEvent(db, s.org.id);
  const otherTt = await buildTicketType(db, other.id);
  const elsewhere = await buildCompTicket(db, otherTt, s.org.id);
  const url = `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`;
  const unknown = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: "no-such-code" } });
  assert.equal(unknown.statusCode, 404);
  const wrongEvent = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: elsewhere.code } });
  assert.equal(wrongEvent.statusCode, 404);
  const outsider = await app.inject({ method: "POST", url, headers: auth(s.outsiderToken), payload: { code: 5 } });
  assert.equal(outsider.statusCode, 404);
  const huge = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: "x".repeat(100_000) } });
  assert.equal(huge.statusCode, 404);
  assert.equal(huge.json<ErrorBody>().error.code, "not_found");
  const empty = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: "" } });
  assert.equal(empty.statusCode, 400);
  const bad = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { code: 5 } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json<ErrorBody>().error.code, "validation_error");
  const noAuth = await app.inject({ method: "POST", url, payload: { code: "x" } });
  assert.equal(noAuth.statusCode, 401);
  const status = await one<{ status: string }>(db, "SELECT status FROM tickets WHERE id = $1", [elsewhere.id]);
  assert.equal(status?.status, "valid");
});

test("check-in enqueues ticket.checked_in without the code", async () => {
  const s = await scene();
  await db.query("INSERT INTO webhooks (id, org_id, url, event_types, secret) VALUES (gen_random_uuid()::text, $1, 'https://h.test/x', $2, 's')", [
    s.org.id,
    ["ticket.checked_in"],
  ]);
  const t = await buildCompTicket(db, s.tt, s.org.id);
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`,
    headers: auth(s.staffToken),
    payload: { code: t.code },
  });
  assert.equal(res.statusCode, 200);
  const row = await one<{ payload: { type: string; data: { ticket: Record<string, unknown> } } }>(
    db,
    "SELECT payload FROM webhook_deliveries WHERE org_id = $1",
    [s.org.id],
  );
  assert.equal(row?.payload.type, "ticket.checked_in");
  assert.equal(row?.payload.data.ticket.id, t.id);
  assert.equal("code" in (row?.payload.data.ticket ?? {}), false);
  assert.equal(JSON.stringify(row?.payload).includes(t.code), false);
});

test("attendees: paginated, no codes, search by name or email with % and _ literal", async () => {
  const s = await scene();
  const tt = await buildTicketType(db, s.event.id, { name: "Big", quantity: 100 });
  const a = await buildCompTicket(db, tt, s.org.id, { name: "Ada Lovelace", email: "ada@x.test" });
  const b = await buildCompTicket(db, tt, s.org.id, { name: "100% Bob", email: "bob_b@x.test" });
  const c = await buildCompTicket(db, tt, s.org.id, { name: "Carol", email: "carolxb@x.test" });
  const base = `/api/orgs/${s.org.id}/events/${s.event.id}/attendees`;
  type Page = { items: { id: string; holder_name: string; status: string }[]; next_cursor: string | null };
  const list = async (qs: string) => {
    const res = await app.inject({ method: "GET", url: `${base}${qs}`, headers: auth(s.staffToken) });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<Page>();
  };
  const all = await list("");
  assert.deepEqual(
    all.items.map((i) => i.id),
    [a.id, b.id, c.id],
  );
  assert.equal(JSON.stringify(all).includes(a.code), false);
  assert.equal(all.next_cursor, null);
  assert.deepEqual(
    (await list("?q=LOVELACE")).items.map((i) => i.id),
    [a.id],
  );
  assert.deepEqual(
    (await list("?q=ADA%40X")).items.map((i) => i.id),
    [a.id],
  );
  assert.deepEqual(
    (await list("?q=%25")).items.map((i) => i.id),
    [b.id],
  );
  assert.deepEqual(
    (await list("?q=b_b")).items.map((i) => i.id),
    [b.id],
  );
  assert.deepEqual(
    (await list("?q=_")).items.map((i) => i.id),
    [b.id],
  );
  assert.deepEqual((await list("?q=%5C")).items, []);
  const p1 = await list("?limit=2");
  assert.equal(p1.items.length, 2);
  assert.ok(p1.next_cursor);
  const p2 = await list(`?limit=2&cursor=${encodeURIComponent(p1.next_cursor ?? "")}`);
  assert.deepEqual(
    p2.items.map((i) => i.id),
    [c.id],
  );
  const crossed = await app.inject({ method: "GET", url: `${base}?q=a&cursor=${encodeURIComponent(p1.next_cursor ?? "")}`, headers: auth(s.staffToken) });
  assert.equal(crossed.statusCode, 400);
  const outsider = await app.inject({ method: "GET", url: base, headers: auth(s.outsiderToken) });
  assert.equal(outsider.statusCode, 404);
  const zero = await app.inject({ method: "GET", url: `${base}?limit=0`, headers: auth(s.staffToken) });
  assert.equal(zero.statusCode, 400);
});

test("import issues comp tickets for valid rows and reports invalid ones", async () => {
  const s = await scene();
  const body = multipart(Buffer.from("email,name,ticket_type\na@x.test,Ada,GA\nbad,Bob,GA\nc@x.test,Cy,Nope\nd@x.test,Dee,GA\n"));
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees/import`,
    headers: { ...auth(s.staffToken), "content-type": body.contentType },
    payload: body.payload,
  });
  assert.equal(res.statusCode, 200, res.body);
  const out = res.json<{ imported: number; errors: { row: number; reason: string }[] }>();
  assert.equal(out.imported, 2);
  assert.deepEqual(
    out.errors.map((e) => e.row),
    [2, 3],
  );
  const tickets = await db.query<{ holder_email: string; holder_name: string; price_cents: number; order_id: string | null; status: string }>(
    "SELECT holder_email, holder_name, price_cents, order_id, status FROM tickets WHERE event_id = $1 ORDER BY seq",
    [s.event.id],
  );
  assert.deepEqual(tickets.rows, [
    { holder_email: "a@x.test", holder_name: "Ada", price_cents: 0, order_id: null, status: "valid" },
    { holder_email: "d@x.test", holder_name: "Dee", price_cents: 0, order_id: null, status: "valid" },
  ]);
  const tt = await one<{ issued: number }>(db, "SELECT issued FROM ticket_types WHERE id = $1", [s.tt.id]);
  assert.equal(tt?.issued, 2);
  const ledger = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM ledger_entries WHERE org_id = $1", [s.org.id]);
  assert.equal(ledger?.n, 0);
});

test("import beyond remaining is 409 sold_out and creates nothing", async () => {
  const s = await scene();
  const rows = Array.from({ length: 6 }, (_, i) => `g${i}@x.test,G${i},GA`).join("\n");
  const body = multipart(Buffer.from(`email,name,ticket_type\n${rows}\n`));
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees/import`,
    headers: { ...auth(s.ownerToken), "content-type": body.contentType },
    payload: body.payload,
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json<ErrorBody>().error.code, "sold_out");
  const n = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM tickets WHERE event_id = $1", [s.event.id]);
  assert.equal(n?.n, 0);
});

test("import: over 1 MB or over 1,000 rows is 413; not multipart or wrong header is 400; outsider 404", async () => {
  const s = await scene();
  const url = `/api/orgs/${s.org.id}/events/${s.event.id}/attendees/import`;
  const send = async (content: Buffer, token = s.staffToken) => {
    const body = multipart(content);
    return app.inject({ method: "POST", url, headers: { ...auth(token), "content-type": body.contentType }, payload: body.payload });
  };
  const big = Buffer.concat([Buffer.from("email,name,ticket_type\n"), Buffer.alloc(1_048_576, 0x61)]);
  const tooBig = await send(big);
  assert.equal(tooBig.statusCode, 413);
  assert.equal(tooBig.json<ErrorBody>().error.code, "payload_too_large");
  const many = Array.from({ length: 1001 }, (_, i) => `m${i}@x.test,M,GA`).join("\n");
  assert.equal((await send(Buffer.from(`email,name,ticket_type\n${many}\n`))).statusCode, 413);
  assert.equal((await send(Buffer.from("mail,nom,type\na@x.test,A,GA\n"))).statusCode, 400);
  assert.equal((await send(Buffer.from("email,name,ticket_type\n"), s.outsiderToken)).statusCode, 404);
  const json = await app.inject({ method: "POST", url, headers: auth(s.staffToken), payload: { file: "email,name,ticket_type" } });
  assert.equal(json.statusCode, 400);
  const n = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM tickets WHERE event_id = $1", [s.event.id]);
  assert.equal(n?.n, 0);
});

test("export lists every ticket in every status as formula-safe text/csv without codes", async () => {
  const s = await scene();
  const a = await buildCompTicket(db, s.tt, s.org.id, { name: "=HYPERLINK(\"http://evil\")", email: "a@x.test" });
  const b = await buildCompTicket(db, s.tt, s.org.id, { name: "Bee", email: "b@x.test" });
  await db.query("UPDATE tickets SET status = 'void' WHERE id = $1", [b.id]);
  const res = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees.csv`, headers: auth(s.staffToken) });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["content-type"]), /^text\/csv/);
  const lines = res.body.trim().split("\n");
  assert.equal(lines[0], '"ticket_id","email","name","ticket_type","seat","status","checked_in_at"');
  assert.equal(lines[1], `"${a.id}","a@x.test","'=HYPERLINK(""http://evil"")","GA","","valid",""`);
  assert.equal(lines[2], `"${b.id}","b@x.test","Bee","GA","","void",""`);
  assert.equal(res.body.includes(a.code), false);
  const outsider = await app.inject({ method: "GET", url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees.csv`, headers: auth(s.outsiderToken) });
  assert.equal(outsider.statusCode, 404);
});

test("covers: PNG and JPEG by content, others 400, over 5 MB 413, replaced, public only when published", async () => {
  const s = await scene();
  const url = `/api/orgs/${s.org.id}/events/${s.event.id}/cover`;
  const put = (content: Buffer, o: { filename?: string; type?: string } = {}, token = s.staffToken) => {
    const body = multipart(content, o);
    return app.inject({ method: "PUT", url, headers: { ...auth(token), "content-type": body.contentType }, payload: body.payload });
  };
  const png = await put(PNG, { filename: "cover.gif", type: "image/gif" });
  assert.equal(png.statusCode, 200, png.body);
  assert.deepEqual(png.json(), { cover_url: `/api/events/${s.event.id}/cover` });
  const got = await app.inject({ method: "GET", url: `/api/events/${s.event.id}/cover`, headers: { authorization: "Bearer garbage" } });
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers["content-type"], "image/png");
  assert.equal(got.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(got.rawPayload, PNG);

  assert.equal((await put(JPEG, { filename: "x.png", type: "image/png" })).statusCode, 200);
  const replaced = await app.inject({ method: "GET", url: `/api/events/${s.event.id}/cover` });
  assert.equal(replaced.headers["content-type"], "image/jpeg");
  assert.deepEqual(replaced.rawPayload, JPEG);

  const gif = await put(Buffer.from("GIF89a\x01\x00\x01\x00"), { filename: "a.png", type: "image/png" });
  assert.equal(gif.statusCode, 400);
  assert.equal(gif.json<ErrorBody>().error.code, "unsupported_media_type");
  const exact = await put(Buffer.concat([PNG, Buffer.alloc(5_242_880 - PNG.length)]));
  assert.equal(exact.statusCode, 200);
  const huge = await put(Buffer.concat([PNG, Buffer.alloc(5_242_881 - PNG.length)]));
  assert.equal(huge.statusCode, 413);
  assert.equal(huge.json<ErrorBody>().error.code, "payload_too_large");
  assert.equal((await put(PNG, {}, s.outsiderToken)).statusCode, 404);
  const wrongField = multipart(PNG, { field: "image" });
  const wf = await app.inject({ method: "PUT", url, headers: { ...auth(s.staffToken), "content-type": wrongField.contentType }, payload: wrongField.payload });
  assert.equal(wf.statusCode, 400);

  await db.query("UPDATE events SET status = 'draft' WHERE id = $1", [s.event.id]);
  assert.equal((await app.inject({ method: "GET", url: `/api/events/${s.event.id}/cover` })).statusCode, 404);
  const none = await buildEvent(db, s.org.id);
  assert.equal((await app.inject({ method: "GET", url: `/api/events/${none.id}/cover` })).statusCode, 404);
});

test("import: a row with a NUL byte in a cell is reported and skipped, the other rows are imported", async () => {
  const s = await scene();
  const body = multipart(Buffer.from("email,name,ticket_type\na@x.test,Ada,GA\nb@x.test,B\u0000b,GA\nc@x.test,Cy,G\u0000A\nd@x.test,Dee,GA\n"));
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/attendees/import`,
    headers: { ...auth(s.staffToken), "content-type": body.contentType },
    payload: body.payload,
  });
  assert.equal(res.statusCode, 200, res.body);
  const out = res.json<{ imported: number; errors: { row: number; reason: string }[] }>();
  assert.equal(out.imported, 2);
  assert.deepEqual(
    out.errors.map((e) => e.row),
    [2, 3],
  );
  const names = await db.query<{ holder_name: string }>("SELECT holder_name FROM tickets WHERE event_id = $1 ORDER BY seq", [s.event.id]);
  assert.deepEqual(
    names.rows.map((r) => r.holder_name),
    ["Ada", "Dee"],
  );
});

test("check-in: a code with a NUL byte is 404 not_found", async () => {
  const s = await scene();
  const t = await buildCompTicket(db, s.tt, s.org.id);
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`,
    headers: auth(s.staffToken),
    payload: { code: `${t.code}\u0000` },
  });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json<ErrorBody>().error.code, "not_found");
});
