import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk, listAll } from "../lib/http.ts";
import { addMember, createOrg, createTicketType, email, paidOrder, publish, register, world } from "../lib/fixtures.ts";
import type { Event, EventBody, Org, Ticket, TicketType, User } from "../lib/fixtures.ts";
import { csvText, importCsv, parseCsv } from "../lib/files.ts";
import { createTeam, listTeams } from "../lib/teams.ts";

const SAMPLES: Record<string, string> = {
  combining: "Café Amélie",
  precomposed: "Café Zoë Ångström",
  emoji: "Launch 🚀 Party 🎉",
  zwj: "Family 👩‍👩‍👧‍👦 Day",
  flags: "🇨🇦 vs 🇫🇷",
  cjk: "東京ドーム コンサート",
  rtl: "حفلة موسيقية",
  astral: "𝔊𝔞𝔱𝔢𝔥𝔬𝔲𝔰𝔢",
  mixed: "Ünïcödé ñ ß ﬁ İı",
};

describe("text edges: multi-byte and combining characters", { concurrency: true }, () => {
  test("C-019 C-020 C-150 C-157 C-160 C-167 multi-byte, combining and emoji user and org names come back exactly as sent", async () => {
    for (const [what, text] of Object.entries(SAMPLES)) {
      const a = await register({ name: text });
      assert.equal(a.user.name, text, `${what}: register returns the name as sent`);
      const me = expectOk(await api<{ user: User }>("GET", "/api/me", { token: a.token })).user;
      assert.equal(me.name, text, `${what}: GET /api/me returns the name as sent`);
      const org = await createOrg(a.token, text);
      assert.equal(org.name, text, `${what}: create org returns the name as sent`);
      assert.equal(expectOk(await api<{ org: Org }>("GET", `/api/orgs/${org.id}`, { token: a.token })).org.name, text, `${what}: GET org`);
    }
  });

  test("C-212 C-228 C-238 C-217 multi-byte event titles, descriptions and ticket type names come back exactly as sent, on org and public reads", async () => {
    const w = await world({ publish: false });
    for (const [what, text] of Object.entries(SAMPLES)) {
      const ev = expectOk(
        await api<{ event: Event }>("POST", `/api/orgs/${w.org.id}/events`, {
          token: w.owner.token,
          body: { title: text, description: `${text}\n${text}`, timezone: "Asia/Tokyo", starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T22:00" },
        }),
        201,
      ).event;
      assert.equal(ev.title, text, `${what}: create returns the title`);
      const tt = await createTicketType(w.owner.token, w.org.id, ev.id, { name: text });
      assert.equal(tt.name, text, `${what}: create returns the ticket type name`);
      await publish(w.owner.token, w.org.id, ev.id);
      const pub = expectOk(await api<EventBody>("GET", `/api/events/${ev.id}`));
      assert.equal(pub.event.title, text, `${what}: public detail title`);
      assert.equal(pub.event.description, `${text}\n${text}`, `${what}: public detail description`);
      assert.equal(pub.ticket_types[0]?.name, text, `${what}: public ticket type name`);
      const org = expectOk(await api<EventBody>("GET", `/api/orgs/${w.org.id}/events/${ev.id}`, { token: w.staff.token }));
      assert.equal(org.event.title, text, `${what}: org detail title`);
    }
  });

  test("C-212 C-251 C-220 a PATCH with a multi-byte title changes only the title and stores it exactly", async () => {
    const w = await world();
    const text = SAMPLES.zwj ?? "";
    const patched = expectOk(await api<{ event: Event }>("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { title: text } })).event;
    assert.equal(patched.title, text);
    assert.equal(patched.description, w.event.description);
    const tt = expectOk(await api<{ ticket_type: TicketType }>("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.tt.id}`, { token: w.owner.token, body: { name: text } })).ticket_type;
    assert.equal(tt.name, text);
    assert.equal(tt.price_cents, w.tt.price_cents);
  });

  test("C-572 C-575 multi-byte team names come back exactly as sent in the team list", async () => {
    const w = await world();
    const made = [];
    for (const text of Object.values(SAMPLES)) made.push(await createTeam(w.owner.token, w.org.id, null, text));
    const listed = await listTeams(w.staff.token, w.org.id);
    for (const t of made) assert.equal(listed.find((x) => x.id === t.id)?.name, t.name);
    assert.deepEqual(made.map((t) => t.name), Object.values(SAMPLES));
  });

  test("C-428 C-363 a buyer's multi-byte name is the holder name on the attendee list", async () => {
    const w = await world();
    const buyer = await register({ name: SAMPLES.combining ?? "" });
    await paidOrder(buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const rows = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.holder_name, SAMPLES.combining);
  });

  test("C-449 C-451 ?q= matches a multi-byte substring, and matches accented letters ignoring case", async () => {
    const w = await world({ tt: { quantity: 20, name: "General" } });
    const rows = [
      [email("zoe"), "Zoë Ångström", "General"],
      [email("rocket"), "Ana 🚀 Ruiz", "General"],
      [email("tokyo"), "東京 太郎", "General"],
      [email("plain"), "Plain Person", "General"],
    ];
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows)));
    const q = async (term: string) =>
      (await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees?q=${encodeURIComponent(term)}`, w.staff.token)).map((t) => t.holder_name).sort();
    assert.deepEqual(await q("ångström"), ["Zoë Ångström"], "lower-case accented query");
    assert.deepEqual(await q("ÅNGSTRÖM"), ["Zoë Ångström"], "upper-case accented query");
    assert.deepEqual(await q("ZOË"), ["Zoë Ångström"], "upper-case Ë matches ë");
    assert.deepEqual(await q("🚀"), ["Ana 🚀 Ruiz"], "an emoji substring");
    assert.deepEqual(await q("東京"), ["東京 太郎"], "a CJK substring");
    assert.deepEqual(await q("ö"), ["Zoë Ångström"], "a single multi-byte letter");
  });

  test("C-456 C-457 C-462 C-827 a CSV row names a multi-byte ticket type name and its multi-byte holder name survives into the export", async () => {
    const typeName = "Entrée VIP 🎟️";
    const holder = "Renée Œuvre 👩‍👩‍👧‍👦";
    const w = await world({ tt: { quantity: 20, name: typeName } });
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[email("csv"), holder, typeName]])));
    assert.equal(res.imported, 1, `the row matched the ticket type by its multi-byte name: ${JSON.stringify(res)}`);
    const csv = await api("GET", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees.csv`, { token: w.staff.token });
    assert.equal(csv.status, 200);
    const [header, ...data] = parseCsv(csv.text).filter((r) => !(r.length === 1 && r[0] === ""));
    assert.ok(header);
    const row = data[0] ?? [];
    const cell = (name: string) => row[header.indexOf(name)];
    assert.equal(cell("name"), holder, "the holder name in the export");
    assert.equal(cell("ticket_type"), typeName, "the ticket type name in the export");
  });

  test("C-555 C-556 invalid UTF-8 bytes and lone surrogates in a JSON body are a 4xx or stored, never a 5xx", async () => {
    const a = await register();
    const bad = Buffer.concat([Buffer.from('{"name":"Org ', "utf8"), Buffer.from([0xc3, 0x28, 0xff, 0xfe]), Buffer.from(`","slug":"s-${Date.now()}"}`, "utf8")]);
    const r1 = await api("POST", "/api/orgs", { token: a.token, raw: bad, headers: { "content-type": "application/json" } });
    assert.ok(r1.status < 500, `${r1.req}: invalid UTF-8 gave ${r1.status} ${r1.text.slice(0, 200)}`);
    const lone = `{"name":"Org \\ud800 x","slug":"s-${Date.now()}-b"}`;
    const r2 = await api("POST", "/api/orgs", { token: a.token, raw: lone, headers: { "content-type": "application/json" } });
    assert.ok(r2.status < 500, `${r2.req}: a lone surrogate gave ${r2.status} ${r2.text.slice(0, 200)}`);
    const r3 = await api("POST", "/api/auth/register", { body: { email: email("sur"), password: "long-enough-pw", name: "\ud83d" } });
    assert.ok(r3.status < 500, `${r3.req}: a lone surrogate name gave ${r3.status} ${r3.text.slice(0, 200)}`);
    expectOk(await api("GET", "/api/me", { token: a.token }));
  });

  test("C-182 C-201 adding a member whose email differs only in case from an existing member is 409 already_member", async () => {
    const w = await world();
    const res = await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.owner.token, body: { email: w.staff.email.toUpperCase(), role: "owner" } });
    assert.equal(res.status, 409, `${res.req}: ${res.status} ${res.text.slice(0, 200)}`);
    assert.equal(res.err?.code, "already_member");
    const another = await register({ email: `MiXeD-${Date.now()}@Example.COM` });
    const added = await addMember(w.owner.token, w.org.id, another.email.toLowerCase(), "staff");
    assert.equal(added.user.id, another.user.id, "the lower-case email finds the mixed-case user");
    const again = await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.owner.token, body: { email: another.email, role: "staff" } });
    assert.equal(again.status, 409, `${again.req}: ${again.status} ${again.text.slice(0, 200)}`);
    assert.equal(again.err?.code, "already_member");
  });

  test("C-303 C-462 C-832 a CSV row's email in another case gives the ticket to the registered user: listed, readable with its code and transferable", async () => {
    const w = await world({ tt: { quantity: 5, name: "General" } });
    const holder = await register({ email: `csv-case-${Date.now()}@example.com` });
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[holder.email.toUpperCase(), "Case Holder", "General"]])));
    const mine = await listAll<Ticket>("/api/me/tickets", holder.token);
    assert.equal(mine.length, 1, "the imported ticket is listed for the lower-case account");
    const t = mine[0];
    assert.ok(t);
    const read = expectOk(await api<{ ticket: Ticket }>("GET", `/api/tickets/${t.id}`, { token: holder.token })).ticket;
    assert.equal(typeof read.code, "string", "the holder sees the code");
    const moved = await api<{ ticket: Ticket }>("POST", `/api/tickets/${t.id}/transfer`, { token: holder.token, body: { to_email: email("next") } });
    assert.equal(moved.status, 200, `${moved.req}: ${moved.status} ${moved.text.slice(0, 200)}`);
  });
});
