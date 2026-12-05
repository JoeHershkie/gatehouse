import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "./lib/http.ts";
import { email, paidOrder, publish, refundReq, register, world } from "./lib/fixtures.ts";
import type { OrderItem, Ticket, TicketType } from "./lib/fixtures.ts";
import { csvText, importCsv } from "./lib/files.ts";
import { checkInReq, first, held, recipient, sameEmail, shout, sold, startEvent, ticketReq, transfer, transferReq } from "./lib/transfers.ts";

const GHOST = "00000000-0000-4000-8000-00000000beef";

describe("ticket transfers: the stated case", () => {
  test("C-828 C-844 C-845 C-846 the holder transfers a valid ticket: 200 {ticket} with holder_email set to to_email and transfer_count 1", async () => {
    const s = await sold();
    const t = first(s);
    const to = await recipient();
    const res = await transferReq(s.buyer.token, t.id, { to_email: to.email });
    const body = expectOk(res);
    assert.ok(body.ticket && typeof body.ticket === "object", `${res.req}: expected {ticket}, got ${res.text.slice(0, 200)}`);
    assert.equal(body.ticket.id, t.id);
    sameEmail(body.ticket.holder_email, to.email, "holder_email after the transfer");
    assert.equal(body.ticket.transfer_count, 1);
    assert.equal(body.ticket.status, "valid");
  });

  test("C-830 C-832 the holder reads their ticket with GET /api/tickets/{id}: 200 {ticket} with its code and transfer_count 0 before any transfer", async () => {
    const s = await sold();
    const t = first(s);
    const got = await held(s.buyer.token, t.id);
    assert.equal(got.id, t.id);
    assert.equal(got.code, t.code);
    sameEmail(got.holder_email, s.buyer.email, "holder_email");
    assert.equal(got.transfer_count, 0);
  });

  test("C-845 C-830 C-832 the new holder reads the ticket with a new code; the old code is gone", async () => {
    const s = await sold();
    const t = first(s);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    const got = await held(to.token, t.id);
    assert.equal(typeof got.code, "string");
    assert.ok((got.code ?? "").length > 0, "the new code is not empty");
    assert.notEqual(got.code, t.code, "a transfer issues a new code");
    sameEmail(got.holder_email, to.email, "holder_email");
    assert.equal(got.transfer_count, 1);
  });

  test("C-832 C-840 the holder is matched by email ignoring case, on both routes and as to_email", async () => {
    const s = await sold();
    const t = first(s);
    const lower = `case-${email("x").toLowerCase()}`;
    const to = await register({ email: lower });
    await transfer(s.buyer.token, t.id, shout(lower));
    const got = await held(to.token, t.id);
    sameEmail(got.holder_email, lower, "holder_email");
    const next = await recipient();
    expectOk(await transferReq(to.token, t.id, { to_email: next.email }));
    sameEmail((await held(next.token, t.id)).holder_email, next.email, "holder_email after the second transfer");
  });

  test("C-842 C-849 the recipient needs no account: the transfer succeeds, and once they register they see it in my tickets and on GET /api/tickets/{id}", async () => {
    const s = await sold();
    const t = first(s);
    const later = `later-${email("nobody")}`;
    const out = await transfer(s.buyer.token, t.id, later);
    sameEmail(out.holder_email, later, "holder_email");
    const acct = await register({ email: later });
    const mine = expectOk(await api<{ items: Ticket[] }>("GET", "/api/me/tickets?limit=100", { token: acct.token })).items;
    const seen = mine.find((x) => x.id === t.id);
    assert.ok(seen, "the registered recipient sees the transferred ticket in GET /api/me/tickets");
    assert.equal(typeof (await held(acct.token, t.id)).code, "string");
  });

  test("C-849 C-850 after a transfer the new holder sees the ticket in GET /api/me/tickets with its new code, and the previous holder no longer does", async () => {
    const s = await sold(2);
    const [t, kept] = s.tickets;
    assert.ok(t && kept);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    const theirs = expectOk(await api<{ items: Ticket[] }>("GET", "/api/me/tickets?limit=100", { token: to.token })).items;
    const got = theirs.find((x) => x.id === t.id);
    assert.ok(got, "the new holder's ticket list has the ticket");
    assert.equal(typeof got.code, "string");
    assert.notEqual(got.code, t.code);
    const mine = expectOk(await api<{ items: Ticket[] }>("GET", "/api/me/tickets?limit=100", { token: s.buyer.token })).items;
    assert.ok(!mine.some((x) => x.id === t.id), "the previous holder still lists the transferred ticket");
    assert.ok(mine.some((x) => x.id === kept.id), "the previous holder keeps the ticket they did not transfer");
  });

  test("C-847 C-824 a transfer keeps the ticket's id, order, ticket type, event, seat and every money field", async () => {
    const s = await sold(1, { event: { tax_rate_bps: 1300 }, tt: { price_cents: 2000, fee_cents: 150 } });
    const t = first(s);
    const before = await held(s.buyer.token, t.id);
    for (const k of ["price_cents", "price_paid_cents", "fee_cents", "tax_cents"] as const) assert.equal(typeof before[k], "number", `ticket ${k} must be a number before the transfer`);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    const after = await held(to.token, t.id);
    for (const k of ["id", "order_id", "ticket_type_id", "event_id", "seat", "price_cents", "price_paid_cents", "fee_cents", "tax_cents", "status"] as const) {
      assert.deepEqual(after[k], before[k], `ticket ${k} changed on transfer`);
    }
    assert.equal(after.seat, null, "an unseated ticket keeps seat: null");
  });

  test("C-824 C-847 a transferred seated ticket keeps its seat label", async () => {
    const w = await world({ publish: false });
    const tt = expectOk(
      await api<{ ticket_type: TicketType }>("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types`, {
        token: w.owner.token,
        body: { name: "Seated", price_cents: 1000, seats: ["A1", "BAL-3"] },
      }),
      201,
    ).ticket_type;
    await publish(w.owner.token, w.org.id, w.event.id);
    const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, seats: ["BAL-3"] } as unknown as OrderItem]);
    const t = paid.tickets[0];
    assert.ok(t);
    assert.equal(t.seat, "BAL-3");
    const to = await recipient();
    await transfer(w.buyer.token, t.id, to.email);
    assert.equal((await held(to.token, t.id)).seat, "BAL-3");
  });

  test("C-843 C-874 C-846 a ticket can be transferred 3 times, back to an earlier holder too; the fourth attempt is 409 transfer_limit_reached and changes nothing", async () => {
    const s = await sold();
    const t = first(s);
    const a = await recipient("A");
    const b = await recipient("B");
    assert.equal((await transfer(s.buyer.token, t.id, a.email)).transfer_count, 1);
    assert.equal((await transfer(a.token, t.id, b.email)).transfer_count, 2);
    assert.equal((await transfer(b.token, t.id, a.email)).transfer_count, 3);
    const code = (await held(a.token, t.id)).code;
    expectError(await transferReq(a.token, t.id, { to_email: b.email }), 409, "transfer_limit_reached");
    const still = await held(a.token, t.id);
    assert.equal(still.transfer_count, 3);
    assert.equal(still.code, code);
    sameEmail(still.holder_email, a.email, "holder_email after the refused fourth transfer");
  });

  test("C-848 C-845 the old code stops working at once: check-in with it is 404 not_found, and the new code checks in", async () => {
    const s = await sold();
    const t = first(s);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    expectError(await checkInReq(s, s.staff.token, t.code), 404, "not_found");
    const fresh = (await held(to.token, t.id)).code;
    const ok = expectOk(await checkInReq(s, s.staff.token, fresh));
    assert.equal(ok.ticket.id, t.id);
    assert.equal(ok.ticket.status, "checked_in");
  });

  test("C-848 every earlier code stays dead after several transfers", async () => {
    const s = await sold();
    const t = first(s);
    const a = await recipient("A");
    const b = await recipient("B");
    await transfer(s.buyer.token, t.id, a.email);
    const mid = (await held(a.token, t.id)).code;
    await transfer(a.token, t.id, b.email);
    for (const old of [t.code, mid]) expectError(await checkInReq(s, s.owner.token, old), 404, "not_found");
    expectOk(await checkInReq(s, s.owner.token, (await held(b.token, t.id)).code));
  });
});

describe("ticket transfers: who may call", () => {
  test("C-829 C-831 both routes need a token: 401 unauthenticated", async () => {
    const s = await sold();
    const t = first(s);
    expectError(await transferReq(undefined, t.id, { to_email: email() }), 401, "unauthenticated");
    expectError(await ticketReq(undefined, t.id), 401, "unauthenticated");
    expectError(await ticketReq("not-a-token", t.id), 401, "unauthenticated");
  });

  test("C-829 C-831 C-833 C-834 anyone but the holder gets 404 on both routes: another user, the org's owner and staff, another org's owner", async () => {
    const s = await sold();
    const t = first(s);
    const stranger = await register();
    const other = await world();
    for (const token of [stranger.token, s.owner.token, s.staff.token, other.owner.token]) {
      expectError(await ticketReq(token, t.id), 404, "not_found");
      expectError(await transferReq(token, t.id, { to_email: stranger.email }), 404, "not_found");
    }
    sameEmail((await held(s.buyer.token, t.id)).holder_email, s.buyer.email, "holder_email after refused transfers");
  });

  test("C-833 C-834 C-835 once passed on, the buyer gets 404 on both routes, and so does every earlier holder", async () => {
    const s = await sold();
    const t = first(s);
    const a = await recipient("A");
    const b = await recipient("B");
    await transfer(s.buyer.token, t.id, a.email);
    expectError(await ticketReq(s.buyer.token, t.id), 404, "not_found");
    expectError(await transferReq(s.buyer.token, t.id, { to_email: b.email }), 404, "not_found");
    await transfer(a.token, t.id, b.email);
    for (const p of [s.buyer, a]) {
      expectError(await ticketReq(p.token, t.id), 404, "not_found");
      expectError(await transferReq(p.token, t.id, { to_email: s.buyer.email }), 404, "not_found");
    }
    expectOk(await ticketReq(b.token, t.id));
  });

  test("C-829 C-831 unknown, malformed and oversized ticket ids are 404 not_found, never 5xx", async () => {
    const u = await register();
    for (const id of [GHOST, "not-an-id", "x".repeat(400), "1"]) {
      expectError(await ticketReq(u.token, id), 404, "not_found");
      expectError(await transferReq(u.token, id, { to_email: email() }), 404, "not_found");
    }
  });
});

describe("ticket transfers: errors", () => {
  test("C-840 C-841 to_email must be a valid email: missing, null, empty, wrong type and malformed are 400 validation_error and change nothing", async () => {
    const s = await sold();
    const t = first(s);
    const bad: unknown[] = [{}, { to_email: null }, { to_email: "" }, { to_email: "   " }, { to_email: 42 }, { to_email: [email()] }, { to_email: "no-at-sign" }, { to_email: "a@" }, { to_email: "@example.com" }, { to_email: `${"x".repeat(400)}@example.com` }];
    for (const body of bad) expectError(await transferReq(s.buyer.token, t.id, body), 400, "validation_error");
    expectError(await api("POST", `/api/tickets/${t.id}/transfer`, { token: s.buyer.token, raw: "{not json", headers: { "content-type": "application/json" } }), 400, "validation_error");
    const still = await held(s.buyer.token, t.id);
    assert.equal(still.transfer_count, 0);
    assert.equal(still.code, t.code);
  });

  test("C-840 C-841 to_email equal to the holder's own email, in any case, is 400 validation_error", async () => {
    const s = await sold();
    const t = first(s);
    for (const e of [s.buyer.email, shout(s.buyer.email), s.buyer.email.charAt(0).toUpperCase() + s.buyer.email.slice(1)]) expectError(await transferReq(s.buyer.token, t.id, { to_email: e }), 400, "validation_error");
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    expectError(await transferReq(to.token, t.id, { to_email: shout(to.email) }), 400, "validation_error");
    assert.equal((await held(to.token, t.id)).transfer_count, 1);
  });

  test("C-836 C-837 a void (refunded) ticket cannot be transferred: 409 ticket_void", async () => {
    const s = await sold();
    const t = first(s);
    expectOk(await refundReq(s.owner.token, s.org.id, s.paid.order.id, [t.id]), 201);
    expectError(await transferReq(s.buyer.token, t.id, { to_email: email() }), 409, "ticket_void");
    assert.equal((await held(s.buyer.token, t.id)).status, "void");
  });

  test("C-836 C-837 a checked-in ticket cannot be transferred: 409 ticket_checked_in", async () => {
    const s = await sold();
    const t = first(s);
    expectOk(await checkInReq(s, s.staff.token, t.code));
    expectError(await transferReq(s.buyer.token, t.id, { to_email: email() }), 409, "ticket_checked_in");
    const still = await held(s.buyer.token, t.id);
    assert.equal(still.status, "checked_in");
    assert.equal(still.transfer_count, 0);
  });

  test("C-836 C-837 a ticket voided by an event cancel cannot be transferred: 409 ticket_void", async () => {
    const s = await sold();
    const t = first(s);
    expectOk(await api("POST", `/api/orgs/${s.org.id}/events/${s.event.id}/cancel`, { token: s.owner.token }));
    expectError(await transferReq(s.buyer.token, t.id, { to_email: email() }), 409, "ticket_void");
  });

  test("C-838 C-839 C-873 once the event has started, transfers are 409 transfer_closed and change nothing", async () => {
    const s = await sold();
    const t = first(s);
    await startEvent(s);
    expectError(await transferReq(s.buyer.token, t.id, { to_email: email() }), 409, "transfer_closed");
    const still = await held(s.buyer.token, t.id);
    assert.equal(still.transfer_count, 0);
    assert.equal(still.code, t.code);
  });

  test("C-838 C-839 C-873 a ticket of an event that is not published (an imported ticket on a draft) is 409 transfer_closed", async () => {
    const w = await world({ publish: false });
    const guest = await register({ name: "Imported Guest" });
    const imported = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[guest.email, "Imported Guest", w.tt.name]])));
    assert.equal(imported.imported, 1, `the draft import created the ticket: ${JSON.stringify(imported)}`);
    const mine = expectOk(await api<{ items: Ticket[] }>("GET", "/api/me/tickets?limit=100", { token: guest.token })).items.filter((x) => x.event_id === w.event.id);
    const t = mine[0];
    assert.ok(t, "the imported guest holds the ticket");
    expectError(await transferReq(guest.token, t.id, { to_email: email() }), 409, "transfer_closed");
  });

  test("C-842 C-828 an imported ticket of a published event can be transferred by its holder", async () => {
    const w = await world();
    const guest = await register({ name: "Imported Guest" });
    expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csvText([[guest.email, "Imported Guest", w.tt.name]])));
    const t = expectOk(await api<{ items: Ticket[] }>("GET", "/api/me/tickets?limit=100", { token: guest.token })).items.find((x) => x.event_id === w.event.id);
    assert.ok(t);
    const to = await recipient();
    assert.equal((await transfer(guest.token, t.id, to.email)).transfer_count, 1);
  });
});

describe("ticket transfers: which error comes first", () => {
  test("C-833 C-840 C-052 a caller who is not the holder gets 404 even with an invalid to_email or a void ticket", async () => {
    const s = await sold(2);
    const [t, v] = s.tickets;
    assert.ok(t && v);
    expectOk(await refundReq(s.owner.token, s.org.id, s.paid.order.id, [v.id]), 201);
    const stranger = await register();
    expectError(await transferReq(stranger.token, t.id, { to_email: "not-an-email" }), 404, "not_found");
    expectError(await transferReq(stranger.token, v.id, { to_email: email() }), 404, "not_found");
  });

  test("C-840 C-836 C-054 the holder sending an invalid to_email gets 400 before the 409 of a void or started ticket", async () => {
    const s = await sold(2);
    const [t, v] = s.tickets;
    assert.ok(t && v);
    expectOk(await refundReq(s.owner.token, s.org.id, s.paid.order.id, [v.id]), 201);
    expectError(await transferReq(s.buyer.token, v.id, { to_email: "not-an-email" }), 400, "validation_error");
    expectError(await transferReq(s.buyer.token, v.id, { to_email: s.buyer.email }), 400, "validation_error");
    await startEvent(s);
    expectError(await transferReq(s.buyer.token, t.id, { to_email: "not-an-email" }), 400, "validation_error");
  });

  test("C-836 C-838 a void ticket of a started event is 409 ticket_void, and a checked-in one is 409 ticket_checked_in, before transfer_closed", async () => {
    const s = await sold(2);
    const [v, c] = s.tickets;
    assert.ok(v && c);
    expectOk(await refundReq(s.owner.token, s.org.id, s.paid.order.id, [v.id]), 201);
    expectOk(await checkInReq(s, s.staff.token, c.code));
    await startEvent(s);
    expectError(await transferReq(s.buyer.token, v.id, { to_email: email() }), 409, "ticket_void");
    expectError(await transferReq(s.buyer.token, c.id, { to_email: email() }), 409, "ticket_checked_in");
  });

  test("C-838 C-843 C-873 C-874 a ticket at its transfer limit on a started event is 409 transfer_closed before transfer_limit_reached", async () => {
    const s = await sold();
    const t = first(s);
    const a = await recipient("A");
    const b = await recipient("B");
    await transfer(s.buyer.token, t.id, a.email);
    await transfer(a.token, t.id, b.email);
    await transfer(b.token, t.id, a.email);
    await startEvent(s);
    expectError(await transferReq(a.token, t.id, { to_email: b.email }), 409, "transfer_closed");
  });
});

describe("refunds of transferred tickets", () => {
  test("C-864 C-865 the owner refunds a transferred ticket through the buyer's order; it becomes void for the new holder", async () => {
    const s = await sold(2);
    const [t, kept] = s.tickets;
    assert.ok(t && kept);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    const r = expectOk(await refundReq(s.owner.token, s.org.id, s.paid.order.id, [t.id]), 201);
    assert.equal(r.refund.order_id, s.paid.order.id);
    assert.deepEqual(r.refund.ticket_ids, [t.id]);
    assert.equal(r.order.id, s.paid.order.id);
    assert.equal(r.order.user_id, s.buyer.user.id);
    assert.equal(r.order.status, "partially_refunded");
    const seen = await held(to.token, t.id);
    assert.equal(seen.status, "void");
    const theirs = expectOk(await api<{ items: Ticket[] }>("GET", "/api/me/tickets?limit=100", { token: to.token })).items.find((x) => x.id === t.id);
    assert.equal(theirs?.status, "void");
    expectError(await checkInReq(s, s.staff.token, seen.code), 409, "ticket_void");
  });

  test("C-864 the refund amount of a transferred ticket is what the buyer paid for it", async () => {
    const s = await sold(1, { tt: { price_cents: 3100 } });
    const t = first(s);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    const r = expectOk(await refundReq(s.owner.token, s.org.id, s.paid.order.id, [t.id]), 201);
    assert.equal(r.refund.amount_cents, 3100);
    assert.equal(r.order.status, "refunded");
  });
});
