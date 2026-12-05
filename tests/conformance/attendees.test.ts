import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, listAll } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { createEvent, createTicketType, email, paidOrder, publish, register, uid, world } from "./lib/fixtures.ts";
import type { Ticket, World } from "./lib/fixtures.ts";
import { csvText, importCsv } from "./lib/files.ts";

const path = (w: World, eventId = w.event.id) => `/api/orgs/${w.org.id}/events/${eventId}/attendees`;

async function seed(w: World, names: string[]): Promise<{ name: string; email: string }[]> {
  const rows = names.map((name) => ({ name, email: email("att") }));
  const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText(rows.map((r) => [r.email, r.name, w.tt.name]))));
  assert.equal(res.imported, rows.length, `import of ${rows.length} holders`);
  return rows;
}

async function search(w: World, q: string): Promise<Ticket[]> {
  return listAll<Ticket>(`${path(w)}?q=${encodeURIComponent(q)}`, w.staff.token);
}

describe("attendee list", () => {
  test("C-427 C-428 C-125 the owner gets a paginated list of the event's tickets with holder and status", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const page = expectOk(await api<Page<Ticket>>("GET", path(w), { token: w.owner.token }));
    assert.ok(Array.isArray(page.items));
    assert.ok(page.next_cursor === null || typeof page.next_cursor === "string");
    assert.deepEqual(page.items.map((t) => t.id).sort(), o.tickets.map((t) => t.id).sort());
    for (const t of page.items) {
      assert.equal(t.holder_email.toLowerCase(), w.buyer.email.toLowerCase());
      assert.equal(t.holder_name, w.buyer.name);
      assert.equal(t.status, "valid");
    }
  });

  test("C-427 C-126 staff can view attendees", async () => {
    const w = await world();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const page = expectOk(await api<Page<Ticket>>("GET", path(w), { token: w.staff.token }));
    assert.equal(page.items.length, 1);
  });

  test("C-127 a non-member, even a buyer, gets 404 for the attendee list", async () => {
    const w = await world();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await api("GET", path(w), { token: w.buyer.token }), 404, "not_found");
    const other = await world();
    expectError(await api("GET", path(w), { token: other.owner.token }), 404, "not_found");
    expectError(await api("GET", path(other, w.event.id), { token: other.owner.token }), 404, "not_found");
  });

  test("C-427 the list holds only this event's tickets and pages oldest first", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const ev2 = await createEvent(w.owner.token, w.org.id);
    const tt2 = await createTicketType(w.owner.token, w.org.id, ev2.id);
    await publish(w.owner.token, w.org.id, ev2.id);
    await paidOrder(w.buyer.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 2 }]);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
      ids.push(...o.tickets.map((t) => t.id));
    }
    const p1 = expectOk(await api<Page<Ticket>>("GET", `${path(w)}?limit=2`, { token: w.staff.token }));
    assert.equal(p1.items.length, 2);
    assert.equal(typeof p1.next_cursor, "string");
    const p2 = expectOk(await api<Page<Ticket>>("GET", `${path(w)}?limit=2&cursor=${encodeURIComponent(p1.next_cursor ?? "")}`, { token: w.staff.token }));
    assert.equal(p2.items.length, 1);
    assert.equal(p2.next_cursor, null);
    assert.deepEqual([...p1.items, ...p2.items].map((t) => t.id), ids);
  });

  test("C-429 C-449 ?q= matches a substring of the holder's name", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const tag = uid();
    await seed(w, [`Alice ${tag}wonder`, `Bob ${tag}builder`, "Carol Unrelated"]);
    const hits = await search(w, `${tag}wond`);
    assert.deepEqual(hits.map((t) => t.holder_name), [`Alice ${tag}wonder`]);
  });

  test("C-450 ?q= matches a substring of the holder's email", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const rows = await seed(w, ["Dana One", "Eli Two"]);
    const target = rows[0]?.email ?? "";
    const local = target.split("@")[0] ?? "";
    const hits = await search(w, local.slice(4));
    assert.deepEqual(hits.map((t) => t.holder_email.toLowerCase()), [target.toLowerCase()]);
  });

  test("C-451 ?q= is case-insensitive for name and email", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const tag = uid();
    const rows = await seed(w, [`Frida ${tag}Kahlo`, "Gus Other"]);
    assert.deepEqual((await search(w, `${tag}KAHLO`.toUpperCase())).map((t) => t.holder_name), [`Frida ${tag}Kahlo`]);
    assert.deepEqual((await search(w, `frida ${tag}kahlo`.toLowerCase())).map((t) => t.holder_name), [`Frida ${tag}Kahlo`]);
    const em = rows[0]?.email ?? "";
    assert.deepEqual((await search(w, em.toUpperCase())).map((t) => t.holder_email.toLowerCase()), [em.toLowerCase()]);
  });

  test("C-452 % in ?q= is matched literally", async () => {
    const w = await world({ tt: { quantity: 50 } });
    await seed(w, ["Pct a%b holder", "Plain axxb holder", "Plain ab holder", "Under a_b holder"]);
    assert.deepEqual((await search(w, "%")).map((t) => t.holder_name), ["Pct a%b holder"]);
    assert.deepEqual((await search(w, "a%b")).map((t) => t.holder_name), ["Pct a%b holder"]);
  });

  test("C-453 _ in ?q= is matched literally", async () => {
    const w = await world({ tt: { quantity: 50 } });
    await seed(w, ["Under a_b holder", "Plain axb holder", "Plain aXb holder", "Pct a%b holder"]);
    assert.deepEqual((await search(w, "_")).map((t) => t.holder_name), ["Under a_b holder"]);
    assert.deepEqual((await search(w, "a_b")).map((t) => t.holder_name), ["Under a_b holder"]);
  });

  test("C-429 C-449 a search that matches nothing returns an empty page, and an empty q returns everyone", async () => {
    const w = await world({ tt: { quantity: 50 } });
    await seed(w, ["Henry One", "Iris Two"]);
    const none = expectOk(await api<Page<Ticket>>("GET", `${path(w)}?q=${uid()}zz`, { token: w.staff.token }));
    assert.deepEqual(none.items, []);
    assert.equal(none.next_cursor, null);
    const all = expectOk(await api<Page<Ticket>>("GET", `${path(w)}?q=`, { token: w.staff.token }));
    assert.equal(all.items.length, 2);
  });

  test("C-429 C-449 search combines with pagination", async () => {
    const w = await world({ tt: { quantity: 50 } });
    const tag = uid();
    await seed(w, [`Jo ${tag} 1`, "Other A", `Jo ${tag} 2`, "Other B", `Jo ${tag} 3`]);
    const q = encodeURIComponent(tag);
    const p1 = expectOk(await api<Page<Ticket>>("GET", `${path(w)}?q=${q}&limit=2`, { token: w.staff.token }));
    assert.equal(p1.items.length, 2);
    assert.equal(typeof p1.next_cursor, "string");
    const p2 = expectOk(await api<Page<Ticket>>("GET", `${path(w)}?q=${q}&limit=2&cursor=${encodeURIComponent(p1.next_cursor ?? "")}`, { token: w.staff.token }));
    assert.equal(p2.next_cursor, null);
    assert.deepEqual([...p1.items, ...p2.items].map((t) => t.holder_name).sort(), [`Jo ${tag} 1`, `Jo ${tag} 2`, `Jo ${tag} 3`]);
  });

  test("C-428 C-449 bought tickets are searchable by the buyer's name", async () => {
    const w = await world();
    const buyer = await register({ name: `Zed ${uid()}Searchable` });
    await paidOrder(buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const hits = await search(w, buyer.name.slice(4).toLowerCase());
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.holder_email.toLowerCase(), buyer.email.toLowerCase());
  });
});
