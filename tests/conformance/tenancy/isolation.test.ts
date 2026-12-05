import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, idem, ok, send } from "./http.ts";
import { makeEvent, order, pay, person, world } from "./world.ts";
import type { Order, Person, Side, Ticket } from "./world.ts";

async function list<T>(path: string, token?: string): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  const sep = path.includes("?") ? "&" : "?";
  for (let i = 0; i < 100; i++) {
    const page: { items: T[]; next_cursor: string | null } = ok(
      await send("GET", `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { token }),
      200,
      `list ${path}`,
    );
    out.push(...page.items);
    cursor = page.next_cursor;
    if (!cursor) return out;
  }
  return out;
}

const ids = (xs: { id: string }[]): string[] => xs.map((x) => x.id);

async function buyIn(s: Side, p: Person): Promise<{ order: Order; tickets: Ticket[] }> {
  const o = await order(p, s.eventId, s.ttId, 3);
  return pay(p, o.id);
}

describe("tenancy: what each list and lookup shows", { concurrency: 4 }, () => {
  test("C-164 C-165 GET /api/orgs lists only the caller's orgs, each with the caller's own role", async () => {
    const w = await world();
    const staffOrgs = await list<{ id: string; role: string }>("/api/orgs", w.a.staff.token);
    assert.deepEqual(staffOrgs.map((o) => [o.id, o.role]), [[w.a.org.id, "staff"]]);
    const ownerOrgs = await list<{ id: string; role: string }>("/api/orgs", w.b.owner.token);
    assert.deepEqual(ownerOrgs.map((o) => [o.id, o.role]), [[w.b.org.id, "owner"]]);
    assert.deepEqual(await list("/api/orgs", w.a.buyer.token), [], "a buyer is not a member of the org they bought from");
  });

  test("C-169 C-170 an org's member list holds only its own members", async () => {
    const w = await world();
    const members = await list<{ user: { id: string }; role: string }>(`/api/orgs/${w.a.org.id}/members`, w.a.staff.token);
    assert.deepEqual(
      members.map((m) => [m.user.id, m.role]).sort(),
      [[w.a.owner.id, "owner"], [w.a.staff.id, "staff"], [w.a.staff2.id, "staff"]].sort(),
    );
  });

  test("C-214 C-215 C-217 an org's event list and event detail hold only its own events", async () => {
    const w = await world();
    const events = ids(await list<{ id: string }>(`/api/orgs/${w.a.org.id}/events`, w.a.staff.token));
    assert.deepEqual(events.sort(), [w.a.eventId, w.a.draftId].sort());
    const detail = ok<{ event: { org_id: string }; ticket_types: { id: string; event_id: string }[] }>(
      await send("GET", `/api/orgs/${w.a.org.id}/events/${w.a.eventId}`, { token: w.a.staff.token }),
      200,
      "event detail",
    );
    assert.equal(detail.event.org_id, w.a.org.id);
    assert.deepEqual(ids(detail.ticket_types), [w.a.ttId]);
  });

  test("C-305 C-306 an org's order list holds only orders for its events, even when one buyer buys from both orgs", async () => {
    const w = await world();
    const cross = await buyIn(w.b, w.a.buyer);
    const orders = await list<{ id: string; event_id: string; org_id: string }>(`/api/orgs/${w.a.org.id}/orders`, w.a.staff.token);
    assert.deepEqual(ids(orders).sort(), [w.a.pending.id, w.a.paid.id].sort());
    for (const o of orders) assert.equal(o.org_id, w.a.org.id);
    const bOrders = ids(await list<{ id: string }>(`/api/orgs/${w.b.org.id}/orders`, w.b.owner.token));
    assert.ok(bOrders.includes(cross.order.id), "org B's list misses an order for its event");
    assert.ok(!bOrders.includes(w.a.paid.id) && !bOrders.includes(w.a.pending.id), "org B's list has org A's orders");
    ok(await send("GET", `/api/orders/${cross.order.id}`, { token: w.b.staff.token }), 200, "org B staff read the order for their event");
    deny(await send("GET", `/api/orders/${cross.order.id}`, { token: w.a.owner.token }), 404, "not_found", "org A's owner reads the buyer's order in org B");
  });

  test("C-368 C-393 the ledger and its summary count only the org's own money", async () => {
    const w = await world();
    const before = ok<{ items: { order_id: string; org_id: string }[]; summary: { gross_cents: number; refunded_cents: number; net_cents: number } }>(
      await send("GET", `/api/orgs/${w.a.org.id}/ledger`, { token: w.a.owner.token }),
      200,
      "ledger",
    );
    assert.deepEqual(before.summary, { gross_cents: 5000, refunded_cents: 0, net_cents: 5000 });
    assert.deepEqual(before.items.map((e) => [e.org_id, e.order_id]), [[w.a.org.id, w.a.paid.id]]);
    const cross = await buyIn(w.b, w.a.buyer);
    const firstB = cross.tickets[0];
    assert.ok(firstB);
    ok(await send("POST", `/api/orgs/${w.b.org.id}/orders/${cross.order.id}/refunds`, { token: w.b.owner.token, idem: idem(), body: { ticket_ids: [firstB.id] } }), 201, "org B refunds");
    const after = ok<{ items: unknown[]; summary: unknown }>(await send("GET", `/api/orgs/${w.a.org.id}/ledger`, { token: w.a.owner.token }), 200, "ledger after");
    assert.deepEqual(after, before, "org B's payment or refund changed org A's ledger");
  });

  test("C-427 C-428 C-429 C-434 attendees and the CSV export hold only that event's tickets", async () => {
    const w = await world();
    const other = await makeEvent(w.a.owner.token, w.a.org.id, true);
    const sameOrg = await pay(w.a.buyer, (await order(w.a.buyer, other.eventId, other.ttId)).id);
    const base = `/api/orgs/${w.a.org.id}/events/${w.a.eventId}`;
    const att = await list<{ id: string; event_id: string }>(`${base}/attendees`, w.a.staff.token);
    const bTickets = ok<{ items: { id: string }[] }>(await send("GET", `/api/orgs/${w.b.org.id}/events/${w.b.eventId}/attendees?limit=100`, { token: w.b.owner.token }), 200, "org B attendees").items;
    assert.ok(att.length >= 2);
    for (const t of att) assert.equal(t.event_id, w.a.eventId);
    for (const t of [...ids(bTickets), ...ids(sameOrg.tickets)]) assert.ok(!ids(att).includes(t), `ticket ${t} of another event is listed`);
    assert.deepEqual(await list(`${base}/attendees?q=${encodeURIComponent(w.b.buyer.email)}`, w.a.staff.token), [], "a search finds another org's buyer");
    assert.deepEqual(await list(`/api/orgs/${w.a.org.id}/events/${w.a.draftId}/attendees`, w.a.staff.token), [], "a draft event lists tickets of the live event");
    const csv = await send("GET", `${base}/attendees.csv`, { token: w.a.staff.token });
    assert.equal(csv.status, 200);
    for (const t of att) assert.ok(csv.text.includes(t.id), `export misses ticket ${t.id}`);
    for (const t of [...ids(bTickets), ...ids(sameOrg.tickets)]) assert.ok(!csv.text.includes(t), `export has ticket ${t} of another event`);
    assert.ok(!csv.text.includes(w.b.buyer.email), "export has another org's buyer");
  });

  test("C-488 an org's webhook list holds only its own webhooks", async () => {
    const w = await world();
    assert.deepEqual(ids(await list<{ id: string }>(`/api/orgs/${w.a.org.id}/webhooks`, w.a.owner.token)), [w.a.webhookId]);
    assert.deepEqual(ids(await list<{ id: string }>(`/api/orgs/${w.b.org.id}/webhooks`, w.b.owner.token)), [w.b.webhookId]);
    deny(await send("GET", `/api/orgs/${w.a.org.id}/webhooks/${w.b.webhookId}/deliveries`, { token: w.a.owner.token }), 404, "not_found", "deliveries of another org's webhook");
  });

  test("C-299 C-300 C-302 C-303 /api/me/orders and /api/me/tickets show only the caller's own", async () => {
    const w = await world();
    await buyIn(w.b, w.a.buyer);
    const mine = await list<{ id: string; user_id: string }>("/api/me/orders", w.a.buyer.token);
    for (const o of mine) assert.equal(o.user_id, w.a.buyer.id);
    const theirs = await list<{ id: string; user_id: string }>("/api/me/orders", w.b.buyer.token);
    assert.deepEqual(ids(theirs).sort(), [w.b.pending.id, w.b.paid.id].sort());
    for (const p of [w.a.owner, w.a.staff, w.stranger]) assert.deepEqual(await list("/api/me/orders", p.token), [], `${p.email} sees orders they did not place`);
    const tickets = await list<Ticket>("/api/me/tickets", w.b.buyer.token);
    assert.equal(tickets.length, 2);
    for (const t of tickets) assert.equal(t.holder_email.toLowerCase(), w.b.buyer.email.toLowerCase());
    for (const p of [w.a.owner, w.a.staff, w.stranger]) assert.deepEqual(await list("/api/me/tickets", p.token), [], `${p.email} sees tickets they do not hold`);
  });

  test("C-300 C-303 C-306 C-214 C-488 query parameters naming another org or user never widen a list", async () => {
    const w = await world();
    const q = `org_id=${w.b.org.id}&org=${w.b.org.slug}&user_id=${w.b.buyer.id}&email=${encodeURIComponent(w.b.buyer.email)}&event_id=${w.b.eventId}`;
    assert.deepEqual(ids(await list<{ id: string }>(`/api/orgs/${w.a.org.id}/orders?${q}`, w.a.owner.token)).sort(), [w.a.pending.id, w.a.paid.id].sort());
    assert.deepEqual(ids(await list<{ id: string }>(`/api/orgs/${w.a.org.id}/events?${q}`, w.a.owner.token)).sort(), [w.a.eventId, w.a.draftId].sort());
    assert.deepEqual(ids(await list<{ id: string }>(`/api/orgs/${w.a.org.id}/webhooks?${q}`, w.a.owner.token)), [w.a.webhookId]);
    const members = await list<{ user: { id: string } }>(`/api/orgs/${w.a.org.id}/members?${q}`, w.a.owner.token);
    assert.ok(!members.some((m) => m.user.id === w.b.buyer.id || m.user.id === w.b.owner.id));
    for (const e of (await list<{ order_id: string }>(`/api/orgs/${w.a.org.id}/ledger?${q}`, w.a.owner.token))) assert.equal(e.order_id, w.a.paid.id);
    assert.deepEqual(await list(`/api/me/orders?${q}`, w.stranger.token), []);
    assert.deepEqual(await list(`/api/me/tickets?${q}`, w.stranger.token), []);
    const att = await list<{ id: string }>(`/api/orgs/${w.a.org.id}/events/${w.a.eventId}/attendees?${q}`, w.a.owner.token);
    assert.ok(!ids(att).includes(w.b.ticket.id));
  });

  test("C-234 C-236 C-237 the public list never shows drafts, and ?org= gives only that org's published events", async () => {
    const w = await world();
    const a = ids(await list<{ id: string }>(`/api/events?org=${w.a.org.slug}`));
    assert.deepEqual(a, [w.a.eventId]);
    const b = ids(await list<{ id: string }>(`/api/events?org=${w.b.org.slug}`, w.a.owner.token));
    assert.deepEqual(b, [w.b.eventId]);
    assert.deepEqual(await list(`/api/events?org=${w.a.org.slug}x`), []);
  });

  test("C-260 C-261 C-441 another org's draft or cancelled event is 404 on the public routes, whoever asks", async () => {
    const w = await world();
    ok(await send("POST", `/api/orgs/${w.a.org.id}/events/${w.a.eventId}/cancel`, { token: w.a.owner.token }), 200, "cancel");
    for (const id of [w.a.draftId, w.a.eventId]) {
      for (const token of [undefined, w.b.owner.token, w.a.owner.token, w.a.staff.token]) {
        deny(await send("GET", `/api/events/${id}`, { token }), 404, "not_found", `public event ${id}`);
        deny(await send("GET", `/api/events/${id}/cover`, { token }), 404, "not_found", `public cover ${id}`);
      }
    }
  });

  test("C-309 C-310 C-311 C-403 nobody orders from or queues for a draft or cancelled event, not even its own staff", async () => {
    const w = await world();
    ok(await send("POST", `/api/orgs/${w.b.org.id}/events/${w.b.eventId}/cancel`, { token: w.b.owner.token }), 200, "cancel");
    for (const [eventId, ttId] of [[w.a.draftId, w.a.draftTtId], [w.b.eventId, w.b.ttId]] as const) {
      for (const p of [w.stranger, w.a.owner, w.a.staff, w.b.owner, w.b.staff]) {
        deny(await send("POST", `/api/events/${eventId}/orders`, { token: p.token, idem: idem(), body: { items: [{ ticket_type_id: ttId, quantity: 1 }] } }), 404, "not_found", `order on ${eventId}`);
        deny(await send("POST", `/api/events/${eventId}/ticket-types/${ttId}/waitlist`, { token: p.token }), 404, "not_found", `waitlist on ${eventId}`);
      }
    }
  });

  test("C-316 C-049 an order naming another org's ticket type is 400 and holds nothing in either org", async () => {
    const w = await world();
    const remaining = async (s: Side): Promise<number | undefined> =>
      ok<{ ticket_types: { remaining: number }[] }>(await send("GET", `/api/events/${s.eventId}`), 200, "public event").ticket_types[0]?.remaining;
    const before = [await remaining(w.a), await remaining(w.b)];
    deny(
      await send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.stranger.token, idem: idem(), body: { items: [{ ticket_type_id: w.b.ttId, quantity: 1 }] } }),
      400,
      "validation_error",
      "another org's ticket type",
    );
    deny(
      await send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.stranger.token, idem: idem(), body: { items: [{ ticket_type_id: w.a.ttId, quantity: 1 }, { ticket_type_id: w.b.ttId, quantity: 1 }] } }),
      400,
      "validation_error",
      "one own and one foreign ticket type",
    );
    assert.deepEqual([await remaining(w.a), await remaining(w.b)], before);
  });

  test("C-448 a ticket code from another org or another event is 404 at check-in and the ticket stays valid", async () => {
    const w = await world();
    const a = `/api/orgs/${w.a.org.id}`;
    deny(await send("POST", `${a}/events/${w.a.eventId}/check-in`, { token: w.a.owner.token, body: { code: w.b.ticket.code } }), 404, "not_found", "org B's code at org A's event");
    deny(await send("POST", `${a}/events/${w.a.draftId}/check-in`, { token: w.a.staff.token, body: { code: w.a.ticket.code } }), 404, "not_found", "org A's code at org A's other event");
    const bAtt = await list<{ id: string; status: string }>(`/api/orgs/${w.b.org.id}/events/${w.b.eventId}/attendees`, w.b.owner.token);
    assert.equal(bAtt.find((t) => t.id === w.b.ticket.id)?.status, "valid");
    const aAtt = await list<{ id: string; status: string }>(`${a}/events/${w.a.eventId}/attendees`, w.a.owner.token);
    assert.equal(aAtt.find((t) => t.id === w.a.ticket.id)?.status, "valid");
  });

  test("C-385 C-049 a refund naming another org's ticket is 400 and refunds nothing anywhere", async () => {
    const w = await world();
    const ledger = async (s: Side): Promise<unknown> => ok(await send("GET", `/api/orgs/${s.org.id}/ledger`, { token: s.owner.token }), 200, "ledger");
    const before = [await ledger(w.a), await ledger(w.b)];
    for (const ticketIds of [[w.b.ticket.id], [w.a.ticket.id, w.b.ticket.id]]) {
      deny(
        await send("POST", `/api/orgs/${w.a.org.id}/orders/${w.a.paid.id}/refunds`, { token: w.a.owner.token, idem: idem(), body: { ticket_ids: ticketIds } }),
        400,
        "validation_error",
        `refund ${ticketIds.join(",")}`,
      );
    }
    assert.deepEqual([await ledger(w.a), await ledger(w.b)], before);
    const order = ok<{ order: { status: string }; tickets: { status: string }[] }>(await send("GET", `/api/orders/${w.b.paid.id}`, { token: w.b.buyer.token }), 200, "org B order");
    assert.equal(order.order.status, "paid");
    for (const t of order.tickets) assert.equal(t.status, "valid");
  });

  test("C-330 C-332 idempotency keys are per user: another user's same key and body makes their own order", async () => {
    const w = await world();
    const key = idem();
    const body = { items: [{ ticket_type_id: w.a.ttId, quantity: 1 }] };
    const first = ok<{ order: Order }>(await send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.a.buyer.token, idem: key, body }), 201, "first user").order;
    const second = ok<{ order: Order }>(await send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.stranger.token, idem: key, body }), 201, "second user").order;
    assert.notEqual(second.id, first.id, "the second user got the first user's order back");
    assert.equal(second.user_id, w.stranger.id);
    const third = ok<{ order: Order }>(
      await send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.b.buyer.token, idem: key, body: { items: [{ ticket_type_id: w.a.ttId, quantity: 2 }] } }),
      201,
      "third user, different body",
    ).order;
    assert.equal(third.user_id, w.b.buyer.id);
    const replay = ok<{ order: Order }>(await send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.a.buyer.token, idem: key, body }), 201, "first user replays").order;
    assert.equal(replay.id, first.id);
  });

  test("C-564 C-330 refund keys are per user: another org's owner reusing a key refunds their own order", async () => {
    const w = await world();
    const key = idem();
    const a = ok<{ refund: { id: string; order_id: string } }>(
      await send("POST", `/api/orgs/${w.a.org.id}/orders/${w.a.paid.id}/refunds`, { token: w.a.owner.token, idem: key, body: { ticket_ids: [w.a.ticket.id] } }),
      201,
      "org A refund",
    ).refund;
    const b = ok<{ refund: { id: string; order_id: string } }>(
      await send("POST", `/api/orgs/${w.b.org.id}/orders/${w.b.paid.id}/refunds`, { token: w.b.owner.token, idem: key, body: { ticket_ids: [w.b.ticket.id] } }),
      201,
      "org B refund, same key",
    ).refund;
    assert.notEqual(b.id, a.id);
    assert.equal(b.order_id, w.b.paid.id);
    const bLedger = ok<{ summary: { refunded_cents: number } }>(await send("GET", `/api/orgs/${w.b.org.id}/ledger`, { token: w.b.owner.token }), 200, "org B ledger");
    assert.equal(bLedger.summary.refunded_cents, 2500);
  });

  test("C-411 C-375 C-376 a waitlist entry is the caller's own: others cannot read or remove it", async () => {
    const w = await world();
    const ev = await makeEvent(w.a.owner.token, w.a.org.id, true, { quantity: 1 });
    await order(w.a.buyer, ev.eventId, ev.ttId);
    const path = `/api/events/${ev.eventId}/ticket-types/${ev.ttId}/waitlist`;
    const queued = await person("queued");
    ok(await send("POST", path, { token: queued.token }), 201, "join");
    for (const p of [w.stranger, w.a.owner, w.a.staff, w.b.owner]) {
      deny(await send("DELETE", path, { token: p.token }), 404, "not_found", `${p.email} leaves a list they are not on`);
      deny(await send("GET", `${path}/me`, { token: p.token }), 404, "not_found", `${p.email} reads a position they do not have`);
    }
    const mine = ok<{ position: number }>(await send("GET", `${path}/me`, { token: queued.token }), 200, "own position");
    assert.equal(mine.position, 1);
  });
});
