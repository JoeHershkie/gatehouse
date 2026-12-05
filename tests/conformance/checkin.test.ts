import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk, listAll } from "./lib/http.ts";
import { createTicketType, paidOrder, publish, createEvent, refundReq, register, world } from "./lib/fixtures.ts";
import type { Ticket, World } from "./lib/fixtures.ts";
import { csvText, importCsv } from "./lib/files.ts";

function checkIn(token: string, w: World, body: unknown, eventId = w.event.id) {
  return api<{ ticket: Ticket }>("POST", `/api/orgs/${w.org.id}/events/${eventId}/check-in`, { token, body });
}

async function boughtTickets(w: World, quantity = 1): Promise<Ticket[]> {
  const o = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity }]);
  assert.equal(o.tickets.length, quantity, "paid order issues one ticket per unit");
  for (const t of o.tickets) assert.equal(typeof t.code, "string", "the buyer sees each ticket's code");
  return o.tickets;
}

describe("check-in", () => {
  test("C-424 C-425 C-442 C-443 C-125 the owner checks in a valid ticket by code: 200 {ticket} checked_in with checked_in_at", async () => {
    const w = await world();
    const [t] = await boughtTickets(w);
    const before = Date.now();
    const body = expectOk(await checkIn(w.owner.token, w, { code: t?.code }));
    assert.equal(body.ticket.id, t?.id);
    assert.equal(body.ticket.status, "checked_in");
    expectIso(body.ticket.checked_in_at, "ticket.checked_in_at");
    assert.ok(Date.parse(body.ticket.checked_in_at ?? "") >= before - 60_000, "checked_in_at is the check-in time");
  });

  test("C-424 C-126 staff can check in a ticket", async () => {
    const w = await world();
    const [t] = await boughtTickets(w);
    const body = expectOk(await checkIn(w.staff.token, w, { code: t?.code }));
    assert.equal(body.ticket.status, "checked_in");
  });

  test("C-127 an attendee (non-member) checking in gets 404, even the ticket's own buyer", async () => {
    const w = await world();
    const [t] = await boughtTickets(w);
    expectError(await checkIn(w.buyer.token, w, { code: t?.code }), 404, "not_found");
    const stranger = await register();
    expectError(await checkIn(stranger.token, w, { code: t?.code }), 404, "not_found");
    const after = expectOk(await api<{ order: unknown; tickets: Ticket[] }>("GET", `/api/orders/${t?.order_id ?? ""}`, { token: w.buyer.token }));
    assert.equal(after.tickets.find((x) => x.id === t?.id)?.status, "valid", "a refused check-in changes nothing");
  });

  test("C-444 C-080 a second check-in of the same code returns 409 already_checked_in", async () => {
    const w = await world();
    const [t] = await boughtTickets(w);
    expectOk(await checkIn(w.staff.token, w, { code: t?.code }));
    expectError(await checkIn(w.staff.token, w, { code: t?.code }), 409, "already_checked_in");
    expectError(await checkIn(w.owner.token, w, { code: t?.code }), 409, "already_checked_in");
  });

  test("C-446 C-081 a void (refunded) ticket returns 409 ticket_void", async () => {
    const w = await world();
    const [t, keep] = await boughtTickets(w, 2);
    expectOk(await refundReq(w.owner.token, w.org.id, t?.order_id ?? "", [t?.id ?? ""]), 201);
    expectError(await checkIn(w.staff.token, w, { code: t?.code }), 409, "ticket_void");
    expectOk(await checkIn(w.staff.token, w, { code: keep?.code }));
  });

  test("C-446 a ticket voided by cancelling the event returns 409 ticket_void", async () => {
    const w = await world();
    const [t] = await boughtTickets(w);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    const res = await checkIn(w.staff.token, w, { code: t?.code });
    expectError(res, 409, "ticket_void");
  });

  test("C-447 an unknown code returns 404", async () => {
    const w = await world();
    await boughtTickets(w);
    expectError(await checkIn(w.staff.token, w, { code: "no-such-ticket-code-0000000000000000" }), 404, "not_found");
  });

  test("C-448 a ticket for a different event of the same org returns 404 and stays valid", async () => {
    const w = await world();
    const other = await createEvent(w.owner.token, w.org.id);
    const ott = await createTicketType(w.owner.token, w.org.id, other.id);
    await publish(w.owner.token, w.org.id, other.id);
    const o = await paidOrder(w.buyer.token, other.id, [{ ticket_type_id: ott.id, quantity: 1 }]);
    const t = o.tickets[0];
    expectError(await checkIn(w.staff.token, w, { code: t?.code }), 404, "not_found");
    const body = expectOk(await checkIn(w.staff.token, w, { code: t?.code }, other.id));
    assert.equal(body.ticket.status, "checked_in", "the ticket is still valid at its own event");
  });

  test("C-448 a ticket from another org's event returns 404", async () => {
    const a = await world();
    const b = await world();
    const [t] = await boughtTickets(b);
    expectError(await checkIn(a.owner.token, a, { code: t?.code }), 404, "not_found");
  });

  test("C-425 a missing, null or wrong-type code is 400 validation_error", async () => {
    const w = await world();
    for (const body of [{}, { code: null }, { code: 12345 }, { code: ["x"] }, { code: { a: 1 } }]) {
      expectError(await checkIn(w.staff.token, w, body), 400, "validation_error");
    }
  });

  test("C-425 an empty code is rejected with a 4xx error", async () => {
    const w = await world();
    const res = await checkIn(w.staff.token, w, { code: "" });
    assert.ok(res.status === 400 || res.status === 404, `${res.req}: expected 400 or 404, got ${res.status}`);
    expectError(res, res.status);
  });

  test("C-447 C-555 a code with a NUL or other control character is 400 or 404, never 5xx, and checks nothing in", async () => {
    const w = await world();
    const [t] = await boughtTickets(w);
    const code = String(t?.code);
    for (const bad of [`${code}\u0000`, `\u0000${code}`, `${code.slice(0, 4)}\u0000${code.slice(4)}`, "\u0000", `${code}\u0001`, `${code}\n`]) {
      const res = await checkIn(w.staff.token, w, { code: bad });
      assert.ok(res.status === 400 || res.status === 404, `${res.req} with code ${JSON.stringify(bad)}: expected 400 or 404, got ${res.status} ${res.text.slice(0, 200)}`);
      expectError(res, res.status);
    }
    const items = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);
    assert.equal(items.find((x) => x.id === t?.id)?.status, "valid");
    expectOk(await checkIn(w.staff.token, w, { code }));
  });

  test("C-442 C-428 a checked-in ticket shows checked_in with checked_in_at in the attendee list", async () => {
    const w = await world();
    const [t, other] = await boughtTickets(w, 2);
    expectOk(await checkIn(w.staff.token, w, { code: t?.code }));
    const items = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);
    const seen = items.find((x) => x.id === t?.id);
    assert.equal(seen?.status, "checked_in");
    expectIso(seen?.checked_in_at, "attendee checked_in_at");
    assert.equal(items.find((x) => x.id === other?.id)?.status, "valid");
  });

  test("C-442 C-424 an imported ticket can be checked in with the code its holder sees", async () => {
    const w = await world({ tt: { price_cents: 1500, quantity: 5 } });
    const holder = await register();
    const imp = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[holder.email, "Imported Holder", w.tt.name]])));
    assert.equal(imp.imported, 1);
    const mine = await listAll<Ticket>("/api/me/tickets", holder.token);
    const t = mine.find((x) => x.event_id === w.event.id);
    assert.ok(t?.code, "the holder sees the imported ticket's code");
    const body = expectOk(await checkIn(w.staff.token, w, { code: t.code }));
    assert.equal(body.ticket.id, t.id);
    assert.equal(body.ticket.status, "checked_in");
  });

  test("C-444 C-387 a checked-in ticket cannot then be refunded and stays checked in", async () => {
    const w = await world();
    const [t] = await boughtTickets(w);
    expectOk(await checkIn(w.staff.token, w, { code: t?.code }));
    expectError(await refundReq(w.owner.token, w.org.id, t?.order_id ?? "", [t?.id ?? ""]), 409, "ticket_checked_in");
    expectError(await checkIn(w.staff.token, w, { code: t?.code }), 409, "already_checked_in");
  });
});
