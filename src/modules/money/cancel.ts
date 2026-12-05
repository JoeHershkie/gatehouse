import type { FastifyRequest } from "fastify";
import { requireMember, requireOwner } from "../../shared/access.ts";
import { many, one, withTx, type Client } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, pathParams, type AppContext } from "../../shared/route.ts";
import { serializeEvent, type EventRow, type OrderRow } from "../../shared/serialize.ts";
import { ORDER_COLUMNS, serializeOrders } from "./order-view.ts";
import { noBody } from "../../shared/validate.ts";

/** Thrown when an order appeared for the event between locking the orders and locking the ticket types.
 * Its code is Postgres's serialization_failure, so withTx runs the whole cancellation again. */
class OrdersMoved extends Error {
  readonly code = "40001";
}

interface VoidedTicket {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
  price_cents: number;
}

/** POST /api/orgs/:orgId/events/:eventId/cancel: 404 (membership, then the event in this org), 403 (owner
 * only), then 409 event_cancelled under the event lock. */
export async function cancelEventHandler(req: FastifyRequest, _reply: unknown, ctx: AppContext): Promise<{ event: ReturnType<typeof serializeEvent> }> {
  const user = caller(req);
  const { orgId = "", eventId = "" } = pathParams(req);
  const role = await requireMember(ctx.db, orgId, user.id);
  const exists = await one(ctx.db, "SELECT 1 FROM events WHERE id = $1 AND org_id = $2", [eventId, orgId]);
  if (!exists) throw notFound();
  requireOwner(role);
  noBody(req.body);
  const event = await withTx(ctx.db, (client) => cancelEventInTx(client, orgId, eventId));
  return { event };
}

/**
 * Cancel an event in one transaction. Locks follow the order every other path uses (event, then orders,
 * then ticket types by id), so a concurrent payment or refund waits instead of deadlocking:
 * 1. the event row; a cancelled event is 409 event_cancelled;
 * 2. its live orders (pending, paid, partially refunded), then its ticket types;
 * 3. pending orders end cancelled (or expired if their hold had lapsed) and give back their holds;
 * 4. every ticket that is not void is voided, checked-in ones included; each paid order gets one refund
 *    of its remaining tickets, one refund ledger entry and one order.refunded, and ends refunded;
 * 5. the waitlist is cleared (no promotion: the event is closed), the event becomes cancelled and
 *    event.cancelled is enqueued last.
 */
export async function cancelEventInTx(client: Client, orgId: string, eventId: string): Promise<ReturnType<typeof serializeEvent>> {
  const event = await one<EventRow>(client, "SELECT * FROM events WHERE id = $1 AND org_id = $2 FOR NO KEY UPDATE", [eventId, orgId]);
  if (!event) throw notFound();
  if (event.status === "cancelled") throw new ApiError("event_cancelled", "The event is already cancelled");

  const live = "status IN ('pending', 'paid', 'partially_refunded')";
  const locked = await many<{ id: string; status: OrderRow["status"] }>(
    client,
    `SELECT id, status FROM orders WHERE event_id = $1 AND ${live} ORDER BY id FOR NO KEY UPDATE`,
    [eventId],
  );
  await client.query("SELECT id FROM ticket_types WHERE event_id = $1 ORDER BY id FOR NO KEY UPDATE", [eventId]);
  const lockedIds = new Set(locked.map((o) => o.id));
  const now = await many<{ id: string }>(client, `SELECT id FROM orders WHERE event_id = $1 AND ${live}`, [eventId]);
  if (now.some((o) => !lockedIds.has(o.id))) throw new OrdersMoved("orders changed while cancelling");

  const pendingIds = locked.filter((o) => o.status === "pending").map((o) => o.id);
  const held = await many<{ ticket_type_id: string; units: number }>(
    client,
    "SELECT ticket_type_id, sum(quantity)::int AS units FROM order_items WHERE order_id = ANY($1::text[]) GROUP BY ticket_type_id",
    [pendingIds],
  );
  await client.query(
    `UPDATE orders SET status = CASE WHEN expires_at <= now() THEN 'expired' ELSE 'cancelled' END, updated_at = now()
      WHERE id = ANY($1::text[])`,
    [pendingIds],
  );

  const voided = await many<VoidedTicket>(
    client,
    "UPDATE tickets SET status = 'void' WHERE event_id = $1 AND status <> 'void' RETURNING id, order_id, ticket_type_id, price_cents",
    [eventId],
  );
  await releaseCounters(client, held, voided);
  await refundPaidOrders(client, orgId, eventId, voided);

  await client.query("DELETE FROM waitlist_entries WHERE ticket_type_id IN (SELECT id FROM ticket_types WHERE event_id = $1)", [eventId]);
  const cancelled = await one<EventRow>(client, "UPDATE events SET status = 'cancelled', updated_at = now() WHERE id = $1 RETURNING *", [eventId]);
  if (!cancelled) throw new Error("event update returned no row");
  const eventJson = serializeEvent(cancelled);
  await enqueueWebhookEvent(client, orgId, "event.cancelled", { event: eventJson }, eventId);
  return eventJson;
}

/** Take the pending holds off `reserved` and the voided tickets off `issued`, one statement for all types. */
async function releaseCounters(client: Client, held: { ticket_type_id: string; units: number }[], voided: VoidedTicket[]): Promise<void> {
  const delta = new Map<string, { reserved: number; issued: number }>();
  const entry = (id: string) => {
    const d = delta.get(id) ?? { reserved: 0, issued: 0 };
    delta.set(id, d);
    return d;
  };
  for (const h of held) entry(h.ticket_type_id).reserved += h.units;
  for (const t of voided) entry(t.ticket_type_id).issued += 1;
  const ids = [...delta.keys()];
  await client.query(
    `UPDATE ticket_types t SET reserved = t.reserved - d.reserved, issued = t.issued - d.issued
       FROM unnest($1::text[], $2::int[], $3::int[]) AS d(id, reserved, issued) WHERE t.id = d.id`,
    [ids, ids.map((id) => delta.get(id)?.reserved ?? 0), ids.map((id) => delta.get(id)?.issued ?? 0)],
  );
}

/** One refund, one refund ledger entry and one order.refunded per order that had tickets voided here. */
async function refundPaidOrders(client: Client, orgId: string, eventId: string, voided: VoidedTicket[]): Promise<void> {
  const byOrder = new Map<string, VoidedTicket[]>();
  for (const t of voided) {
    if (t.order_id === null) continue;
    const list = byOrder.get(t.order_id) ?? [];
    list.push(t);
    byOrder.set(t.order_id, list);
  }
  if (byOrder.size === 0) return;
  const orderIds = [...byOrder.keys()].sort();
  const refundIds = orderIds.map(() => newId());
  const amounts = orderIds.map((id) => (byOrder.get(id) ?? []).reduce((sum, t) => sum + t.price_cents, 0));

  await client.query(
    `INSERT INTO refunds (id, org_id, order_id, amount_cents, reason)
     SELECT r.id, $2, r.order_id, r.amount, 'event_cancelled' FROM unnest($1::text[], $3::text[], $4::bigint[]) AS r(id, order_id, amount)`,
    [refundIds, orgId, orderIds, amounts],
  );
  const ticketIds: string[] = [];
  const ticketRefundIds: string[] = [];
  orderIds.forEach((orderId, i) => {
    for (const t of byOrder.get(orderId) ?? []) {
      ticketIds.push(t.id);
      ticketRefundIds.push(refundIds[i] ?? "");
    }
  });
  await client.query("INSERT INTO refund_tickets (ticket_id, refund_id) SELECT * FROM unnest($1::text[], $2::text[])", [ticketIds, ticketRefundIds]);
  await client.query(
    `INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents)
     SELECT l.id, $2, l.order_id, 'refund', l.amount FROM unnest($1::text[], $3::text[], $4::bigint[]) AS l(id, order_id, amount)`,
    [orderIds.map(() => newId()), orgId, orderIds, amounts],
  );
  const orders = await many<OrderRow>(
    client,
    `UPDATE orders SET status = 'refunded', updated_at = now() WHERE id = ANY($1::text[]) RETURNING ${ORDER_COLUMNS}`,
    [orderIds],
  );
  orders.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const json = await serializeOrders(client, orders);
  for (const o of orders) await enqueueWebhookEvent(client, orgId, "order.refunded", { order: json.get(o.id) }, eventId);
}
