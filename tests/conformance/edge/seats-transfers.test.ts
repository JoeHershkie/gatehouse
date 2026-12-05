import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, listAll } from "../lib/http.ts";
import { register, world } from "../lib/fixtures.ts";
import type { EventBody, OrderBody, Ticket } from "../lib/fixtures.ts";
import { labels, paidSeats, seatMap, seatOrderReq, seatedReq, seatedBody, seatedWorld } from "../lib/seats.ts";
import { checkInReq, first, held, myTickets, sold, transfer, transferReq } from "../lib/transfers.ts";

function codeOf(t: Ticket | undefined, what: string): string {
  assert.ok(t, `${what}: ticket missing`);
  assert.equal(typeof t.code, "string", `${what}: expected a code, got ${JSON.stringify(t.code)}`);
  return t.code as string;
}

describe("seat and transfer edges (Addendum B)", { concurrency: true }, () => {
  test("C-782 C-783 C-784 C-797 5,000 seats is accepted and every one is listed in creation order; 5,001 is 400 and creates nothing", async () => {
    const w = await world({ publish: false });
    const many = labels(5000, "Q");
    const res = await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(many));
    const tt = expectOk(res, 201).ticket_type;
    assert.equal(tt.quantity, 5000);
    assert.equal(tt.remaining, 5000);
    assert.equal(tt.seated, true);
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(labels(5001, "Z"))), 400, "validation_error");
    const detail = expectOk(await api<EventBody>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token }));
    assert.equal(detail.ticket_types.length, 2, "the default type and the 5,000-seat type; the 5,001 one was not created");
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/publish`, { token: w.owner.token }));
    const map = await seatMap(w.event.id, tt.id);
    assert.equal(map.length, 5000);
    assert.deepEqual(map.map((s) => s.label), many, "creation order across 50 pages");
    assert.ok(map.every((s) => s.status === "available"));
  });

  test("C-815 C-266 C-318 a seated type with the default max_per_order takes 10 seats in one order and refuses 11", async () => {
    const s = await seatedWorld(labels(30));
    assert.equal(s.seated.max_per_order, 10);
    expectError(await seatOrderReq(s.buyer.token, s.event.id, [{ ticket_type_id: s.seated.id, seats: labels(11) }]), 400, "max_per_order_exceeded");
    const ok = expectOk(await seatOrderReq(s.buyer.token, s.event.id, [{ ticket_type_id: s.seated.id, seats: labels(10) }]), 201);
    assert.equal(ok.order.items[0]?.quantity, 10);
  });

  test("C-845 C-854 C-856 C-843 a ticket passed on and back to its buyer carries a third code, which the buyer sees again on the order", async () => {
    const s = await sold(1);
    const t = first(s);
    const original = codeOf(t, "the bought ticket");
    const friend = await register({ name: "Friend Person" });
    await transfer(s.buyer.token, t.id, friend.email);
    const friendCode = codeOf(await held(friend.token, t.id), "the friend's ticket");
    await transfer(friend.token, t.id, s.buyer.email.toUpperCase());
    const back = await held(s.buyer.token, t.id);
    const finalCode = codeOf(back, "the ticket back with its buyer");
    assert.equal(back.transfer_count, 2);
    assert.equal(new Set([original, friendCode, finalCode]).size, 3, "each transfer issues a new code");
    const order = expectOk(await api<OrderBody>("GET", `/api/orders/${s.paid.order.id}`, { token: s.buyer.token }));
    assert.equal(codeOf(order.tickets.find((x) => x.id === t.id), "the buyer's order view"), finalCode, "the buyer is the holder again and sees the current code");
    expectError(await transferReq(friend.token, t.id, { to_email: "x@example.com" }), 404, "not_found");
    for (const dead of [original, friendCode]) expectError(await checkInReq(s, s.staff.token, dead), 404, "not_found");
    const mine = await myTickets(s.buyer.token);
    assert.equal(mine.filter((x) => x.id === t.id).length, 1, "the buyer lists it once");
    expectOk(await checkInReq(s, s.staff.token, finalCode));
  });

  test("C-864 C-865 C-383 C-384 C-776 refunding a passed-on ticket and then its sibling moves the order from partially_refunded to refunded", async () => {
    const s = await sold(2);
    const [a, b] = s.tickets;
    assert.ok(a && b);
    const friend = await register();
    await transfer(s.buyer.token, a.id, friend.email);
    const r1 = expectOk(await api<{ refund: { amount_cents: number }; order: { status: string } }>("POST", `/api/orgs/${s.org.id}/orders/${s.paid.order.id}/refunds`, {
      token: s.owner.token,
      idem: `k-${a.id}`,
      body: { ticket_ids: [a.id] },
    }), 201);
    assert.equal(r1.order.status, "partially_refunded");
    assert.equal(r1.refund.amount_cents, a.price_paid_cents ?? a.price_cents);
    assert.equal((await held(friend.token, a.id)).status, "void", "void for its new holder");
    expectError(await transferReq(friend.token, a.id, { to_email: s.buyer.email }), 409, "ticket_void");
    const r2 = expectOk(await api<{ order: { status: string } }>("POST", `/api/orgs/${s.org.id}/orders/${s.paid.order.id}/refunds`, {
      token: s.owner.token,
      idem: `k-${b.id}`,
      body: { ticket_ids: [b.id] },
    }), 201);
    assert.equal(r2.order.status, "refunded");
  });

  test("C-842 C-849 C-303 a ticket passed to an address with no account is listed once that address registers in another case", async () => {
    const s = await sold(1);
    const t = first(s);
    const address = `late-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    await transfer(s.buyer.token, t.id, address.toUpperCase());
    const late = await register({ email: address });
    const listed = await myTickets(late.token);
    assert.deepEqual(listed.map((x) => x.id), [t.id]);
    codeOf(listed[0], "the late registrant's ticket");
  });

  test("C-428 C-859 C-826 after a transfer the attendee list shows one row for the ticket, with the new holder and its seat", async () => {
    const s = await seatedWorld(labels(3, "T"));
    const o = await paidSeats(s.buyer.token, s.event.id, s.seated.id, ["T2"]);
    const t = o.tickets[0];
    assert.ok(t);
    const friend = await register({ name: "Seat Friend" });
    await transfer(s.buyer.token, t.id, friend.email);
    const rows = await listAll<Ticket>(`/api/orgs/${s.org.id}/events/${s.event.id}/attendees`, s.staff.token);
    const mine = rows.filter((r) => r.id === t.id);
    assert.equal(mine.length, 1);
    assert.equal(mine[0]?.holder_email.toLowerCase(), friend.email.toLowerCase());
    assert.equal(mine[0]?.seat, "T2");
  });
});
