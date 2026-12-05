import type { FastifyRequest } from "fastify";
import { orgAccess, requireOrgOwner, requireVisibleEvent } from "../../shared/access.ts";
import { many, one, withTx, type Client } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, pathParams, type AppContext } from "../../shared/route.ts";
import { serializeEvent, type EventRow, type OrderRow } from "../../shared/serialize.ts";
import { ORDER_COLUMNS, serializeOrders } from "./order-view.ts";
import { noBody } from "../../shared/validate.ts";
import { refundCents } from "../../shared/pricing.ts";
import { releaseHolds } from "../orders/inventory.ts";
import { releaseTicketSeats } from "../seats/hold.ts";

/** Thrown when an order appeared for the event between locking the orders and locking the ticket types.
 * Its code is Postgres's serialization_failure, so withTx runs the whole cancellation again. */
class OrdersMoved extends Error {
  readonly code = "40001";
}

interface VoidedTicket {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
  refunded_cents: number;
}

interface LiveTicket {
  id: string;
  order_id: string | null;
  price_paid_cents: number;
  fee_cents: number;
  tax_cents: number;
}

/** POST /api/orgs/:orgId/events/:eventId/cancel: 404 (membership, then an event of this org the caller
 * sees), 403 (owner only, leads included), then 409 event_cancelled under the event lock. */
export async function cancelEventHandler(req: FastifyRequest, _reply: unknown, ctx: AppContext): Promise<{ event: ReturnType<typeof serializeEvent> }> {
  const user = caller(req);
  const { orgId = "", eventId = "" } = pathParams(req);
  const access = await orgAccess(ctx.db, orgId, user.id);
  await requireVisibleEvent(ctx.db, access, eventId);
  requireOrgOwner(access);
  noBody(req.body);
  const event = await withTx(ctx.db, (client) => cancelEventInTx(client, orgId, eventId, ctx.config.orderHoldSeconds));
  return { event };
}

/**
 * Cancel an event in one transaction. Locks follow the order every other path uses (event, then orders,
 * then ticket types by id), so a concurrent payment or refund waits instead of deadlocking:
 * 1. the event row; a cancelled event is 409 event_cancelled;
 * 2. its live orders (pending, paid, partially refunded), then its ticket types;
 * 3. the waitlist is cleared and the event becomes cancelled, so nothing freed below is offered to anyone;
 * 4. pending orders end cancelled (or expired if their hold had lapsed) and give back their holds, seats
 *    and promo redemptions through releaseHolds;
 * 5. every ticket that is not void is voided, checked-in ones included, recording price paid + fee + tax
 *    as refunded (0 for a ticket with no order); its seat is freed; each paid order gets one refund of
 *    those tickets, one refund ledger entry and one order.refunded, and ends refunded;
 * 6. event.cancelled is enqueued last.
 */
async function cancelEventInTx(client: Client, orgId: string, eventId: string, holdSeconds: number): Promise<ReturnType<typeof serializeEvent>> {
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

  await client.query("DELETE FROM waitlist_entries WHERE ticket_type_id IN (SELECT id FROM ticket_types WHERE event_id = $1)", [eventId]);
  const cancelled = await one<EventRow>(client, "UPDATE events SET status = 'cancelled', updated_at = now() WHERE id = $1 RETURNING *", [eventId]);
  if (!cancelled) throw new Error("event update returned no row");

  const pendingIds = locked.filter((o) => o.status === "pending").map((o) => o.id);
  await client.query(
    `UPDATE orders SET status = CASE WHEN expires_at <= now() THEN 'expired' ELSE 'cancelled' END, updated_at = now()
      WHERE id = ANY($1::text[])`,
    [pendingIds],
  );
  await releaseHolds(client, pendingIds, holdSeconds);

  const voided = await voidLiveTickets(client, eventId);
  await releaseTicketSeats(client, voided.map((t) => t.id));
  await releaseIssued(client, voided);
  await refundPaidOrders(client, orgId, eventId, voided);

  const eventJson = serializeEvent(cancelled);
  await enqueueWebhookEvent(client, orgId, "event.cancelled", { event: eventJson }, eventId);
  return eventJson;
}

/** Void every ticket of the event that is not void yet. C-774: a ticket of an order is paid back price
 * paid + fee + tax; a ticket with no order (a comp) was never paid for and records 0. */
async function voidLiveTickets(client: Client, eventId: string): Promise<VoidedTicket[]> {
  const live = await many<LiveTicket>(
    client,
    `SELECT id, order_id, price_paid_cents, fee_cents, tax_cents FROM tickets
      WHERE event_id = $1 AND status <> 'void' ORDER BY id FOR NO KEY UPDATE`,
    [eventId],
  );
  return many<VoidedTicket>(
    client,
    `UPDATE tickets t SET status = 'void', refunded_cents = v.cents
       FROM unnest($1::text[], $2::bigint[]) AS v(id, cents) WHERE t.id = v.id
     RETURNING t.id, t.order_id, t.ticket_type_id, t.refunded_cents`,
    [live.map((t) => t.id), live.map((t) => (t.order_id === null ? 0 : refundCents(t, "event_cancelled")))],
  );
}

/** Take the voided tickets off `issued`, one statement for all types. */
async function releaseIssued(client: Client, voided: VoidedTicket[]): Promise<void> {
  const counts = new Map<string, number>();
  for (const t of voided) counts.set(t.ticket_type_id, (counts.get(t.ticket_type_id) ?? 0) + 1);
  const ids = [...counts.keys()];
  await client.query(
    `UPDATE ticket_types t SET issued = t.issued - d.issued
       FROM unnest($1::text[], $2::int[]) AS d(id, issued) WHERE t.id = d.id`,
    [ids, ids.map((id) => counts.get(id) ?? 0)],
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
  const amounts = orderIds.map((id) => (byOrder.get(id) ?? []).reduce((sum, t) => sum + t.refunded_cents, 0));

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
