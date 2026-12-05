import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildCompTicket, buildEvent, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { many, one } from "../../../src/shared/db.ts";
import { testPool } from "../helpers.ts";
import { bearer, buildPaidOrder, buildPendingOrder, buildWorld, counters, outbox, startApp, subscribeAll, type World } from "./fixtures.ts";

const db = testPool();
let app: FastifyInstance;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

const cancel = (w: World, token = w.ownerToken, eventId = w.event.id) =>
  app.inject({ method: "POST", url: `/api/orgs/${w.org.id}/events/${eventId}/cancel`, headers: bearer(token) });
const errorCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;

test("cancelling voids every ticket, refunds paid orders once each, cancels pending orders and clears the waitlist", async () => {
  const w = await buildWorld(db, { priceCents: 1500 });
  await subscribeAll(db, w.org.id);
  const paid = await buildPaidOrder(db, w, 2);
  const partial = await buildPaidOrder(db, w, 3);
  const refundRes = await app.inject({
    method: "POST",
    url: `/api/orgs/${w.org.id}/orders/${partial.id}/refunds`,
    headers: { ...bearer(w.ownerToken), "idempotency-key": `cancel-${partial.id}` },
    payload: { ticket_ids: [partial.ticketIds[0]] },
  });
  assert.equal(refundRes.statusCode, 201);
  await db.query("UPDATE tickets SET status = 'checked_in', checked_in_at = now() WHERE id = $1", [paid.ticketIds[0]]);
  const pending = await buildPendingOrder(db, w, 4);
  const comp = await buildCompTicket(db, w.tt, w.org.id);
  const waiter = await buildUser(db);
  await db.query("INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1, $2)", [w.tt.id, waiter.id]);
  const deliveriesBefore = (await outbox(db, w.org.id)).length;

  const res = await cancel(w);
  assert.equal(res.statusCode, 200);
  const event = res.json<{ event: { id: string; status: string; updated_at: string } }>().event;
  assert.equal(event.id, w.event.id);
  assert.equal(event.status, "cancelled");

  const live = await many(db, "SELECT 1 FROM tickets WHERE event_id = $1 AND status <> 'void'", [w.event.id]);
  assert.equal(live.length, 0);
  const compRow = await one<{ status: string }>(db, "SELECT status FROM tickets WHERE id = $1", [comp.id]);
  assert.equal(compRow?.status, "void");

  const statuses = await many<{ id: string; status: string }>(db, "SELECT id, status FROM orders WHERE event_id = $1", [w.event.id]);
  assert.deepEqual(Object.fromEntries(statuses.map((o) => [o.id, o.status])), { [paid.id]: "refunded", [partial.id]: "refunded", [pending]: "cancelled" });
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 0 });

  const refunds = await many<{ order_id: string; type: string; amount_cents: number }>(
    db,
    "SELECT order_id, type, amount_cents FROM ledger_entries WHERE org_id = $1 AND type = 'refund' ORDER BY seq",
    [w.org.id],
  );
  assert.deepEqual(refunds, [
    { order_id: partial.id, type: "refund", amount_cents: 1500 },
    ...[
      { order_id: paid.id, type: "refund", amount_cents: 3000 },
      { order_id: partial.id, type: "refund", amount_cents: 3000 },
    ].sort((a, b) => (a.order_id < b.order_id ? -1 : 1)),
  ]);
  const refundedTickets = await many(db, "SELECT 1 FROM refund_tickets rt JOIN tickets t ON t.id = rt.ticket_id WHERE t.event_id = $1", [w.event.id]);
  assert.equal(refundedTickets.length, 5);

  const waitlist = await many(db, "SELECT 1 FROM waitlist_entries WHERE ticket_type_id = $1", [w.tt.id]);
  assert.equal(waitlist.length, 0);

  const deliveries = (await outbox(db, w.org.id)).slice(deliveriesBefore);
  assert.deepEqual(deliveries.map((d) => d.type), ["order.refunded", "order.refunded", "event.cancelled"]);
  const refundedIds = deliveries.slice(0, 2).map((d) => (d.payload.data.order as { id: string; status: string }).id).sort();
  assert.deepEqual(refundedIds, [paid.id, partial.id].sort());
  assert.ok(deliveries.slice(0, 2).every((d) => (d.payload.data.order as { status: string }).status === "refunded"));
  assert.deepEqual(deliveries[2]?.payload.data, { event });
  assert.ok(!JSON.stringify(deliveries).includes("\"code\""));
});

test("the ledger still balances after a cancellation: refunded equals the price of every voided paid ticket", async () => {
  const w = await buildWorld(db, { priceCents: 700 });
  await buildPaidOrder(db, w, 2);
  await buildPaidOrder(db, w, 1);
  assert.equal((await cancel(w)).statusCode, 200);
  const res = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger`, headers: bearer(w.ownerToken) });
  assert.deepEqual(res.json<{ summary: unknown }>().summary, { gross_cents: 2100, refunded_cents: 2100, net_cents: 0, fees_cents: 0, tax_cents: 0 });
});

test("drafts and started events can be cancelled; a second cancel is 409 event_cancelled", async () => {
  const w = await buildWorld(db);
  const draft = await buildEvent(db, w.org.id, { status: "draft" });
  assert.equal((await cancel(w, w.ownerToken, draft.id)).statusCode, 200);
  const started = await buildEvent(db, w.org.id, { startsAt: new Date(Date.now() - 3_600_000) });
  await buildTicketType(db, started.id);
  assert.equal((await cancel(w, w.ownerToken, started.id)).statusCode, 200);
  const again = await cancel(w, w.ownerToken, started.id);
  assert.equal(again.statusCode, 409);
  assert.equal(errorCode(again), "event_cancelled");
});

test("access: outsider and another org's event are 404 (staff included, 404 before 403), staff is 403 on the org's event, a cancelled event stays cancelled", async () => {
  const w = await buildWorld(db);
  const other = await buildWorld(db);
  assert.equal((await cancel(w, w.outsiderToken)).statusCode, 404);
  assert.equal((await cancel(w, w.ownerToken, other.event.id)).statusCode, 404);
  assert.equal((await cancel(w, w.ownerToken, "missing")).statusCode, 404);
  const staff = await cancel(w, w.staffToken);
  assert.equal(staff.statusCode, 403);
  assert.equal(errorCode(staff), "forbidden");
  for (const eventId of ["missing", other.event.id]) {
    const res = await cancel(w, w.staffToken, eventId);
    assert.equal(res.statusCode, 404, eventId);
    assert.equal(errorCode(res), "not_found");
  }
  const anonymous = await app.inject({ method: "POST", url: `/api/orgs/${w.org.id}/events/${w.event.id}/cancel` });
  assert.equal(anonymous.statusCode, 401);
  const status = await one<{ status: string }>(db, "SELECT status FROM events WHERE id = $1", [w.event.id]);
  assert.equal(status?.status, "published");
});

test("a pending order whose hold already lapsed ends expired, not cancelled", async () => {
  const w = await buildWorld(db);
  const pending = await buildPendingOrder(db, w, 2);
  await db.query("UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1", [pending]);
  assert.equal((await cancel(w)).statusCode, 200);
  const row = await one<{ status: string }>(db, "SELECT status FROM orders WHERE id = $1", [pending]);
  assert.equal(row?.status, "expired");
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 0 });
});

test("concurrent cancels of one event: exactly one succeeds and refunds once", async () => {
  const w = await buildWorld(db, { priceCents: 100 });
  const order = await buildPaidOrder(db, w, 3);
  const results = await Promise.all(Array.from({ length: 5 }, () => cancel(w)));
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409, 409, 409, 409]);
  const refunds = await many(db, "SELECT 1 FROM ledger_entries WHERE order_id = $1 AND type = 'refund'", [order.id]);
  assert.equal(refunds.length, 1);
});
