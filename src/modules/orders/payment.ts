import { Type } from "typebox";
import { orgAccess, seesEvent } from "../../shared/access.ts";
import { one, withTx, type Client, type Queryable } from "../../shared/db.ts";
import { ApiError, forbidden, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, type Handler } from "../../shared/route.ts";
import { pathId } from "./params.ts";
import type { OrderRow, TicketRow } from "../../shared/serialize.ts";
import type { AuthUser } from "../../shared/types.ts";
import { noBody, parse } from "../../shared/validate.ts";
import { expireLockedOrders } from "./expiry.ts";
import { lockTicketTypes, releaseHolds } from "./inventory.ts";
import { classifyCard, type CardOutcome } from "./rules.ts";
import { sellOrderSeats } from "../seats/hold.ts";
import { issueTickets, loadItems, orderJson, ticketsJson } from "./store.ts";

export const PayBody = Type.Object({ card_number: Type.String() });
const PayInput = Type.Object({ card_number: Type.Unknown() });

export interface OrderAccess {
  order: OrderRow;
  buyer: boolean;
}

export async function orderAccess(db: Queryable, orderId: string, userId: string): Promise<OrderAccess | null> {
  const row = await one<OrderRow & { member: boolean; team_id: string | null }>(
    db,
    `SELECT o.*, (m.user_id IS NOT NULL) AS member, e.team_id FROM orders o
       JOIN events e ON e.id = o.event_id
       LEFT JOIN memberships m ON m.org_id = o.org_id AND m.user_id = $2
      WHERE o.id = $1 AND (o.user_id = $2 OR m.user_id IS NOT NULL)`,
    [orderId, userId],
  );
  if (!row) return null;
  const { member, team_id, ...order } = row;
  if (order.user_id === userId) return { order, buyer: true };
  if (!member || !seesEvent(await orgAccess(db, order.org_id, userId), team_id)) return null;
  return { order, buyer: false };
}

async function requireBuyer(db: Queryable, orderId: string, user: AuthUser): Promise<void> {
  const access = await orderAccess(db, orderId, user.id);
  if (!access) throw notFound();
  if (!access.buyer) throw forbidden("Only the buyer can pay for or cancel an order");
}

type Locked = { kind: "expired" } | { kind: "pending"; order: OrderRow };

async function lockPendingOrder(c: Client, orderId: string, holdSeconds: number): Promise<Locked> {
  const row = await one<OrderRow & { due: boolean }>(
    c,
    "SELECT *, (status = 'pending' AND expires_at <= now()) AS due FROM orders WHERE id = $1 FOR NO KEY UPDATE",
    [orderId],
  );
  if (!row) throw notFound();
  if (row.due) {
    await expireLockedOrders(c, [row.id], holdSeconds);
    return { kind: "expired" };
  }
  if (row.status !== "pending") throw invalidState(row.status);
  return { kind: "pending", order: row };
}

function invalidState(status: string): ApiError {
  return new ApiError("invalid_order_state", `Order is ${status}`);
}

export const payOrder: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  const orderId = pathId(req, "orderId");
  await requireBuyer(ctx.db, orderId, user);
  const body = parse(PayInput, req.body);
  const { outcome, last4 } = classifyCard(body.card_number);
  const result = await withTx(ctx.db, (c) => payTx(c, orderId, user, outcome, last4, ctx.config.orderHoldSeconds));
  if (result.kind === "expired") throw invalidState("expired");
  return result.body;
};

type PayResult = { kind: "expired" } | { kind: "paid"; body: unknown };

async function payTx(c: Client, orderId: string, user: AuthUser, outcome: CardOutcome, last4: string, holdSeconds: number): Promise<PayResult> {
  const locked = await lockPendingOrder(c, orderId, holdSeconds);
  if (locked.kind === "expired") return locked;
  if (outcome === "declined") throw new ApiError("payment_declined", "The card was declined");
  const items = (await loadItems(c, [orderId])).get(orderId) ?? [];
  await lockTicketTypes(
    c,
    items.map((i) => i.ticket_type_id),
  );
  await c.query(
    `UPDATE ticket_types t SET reserved = t.reserved - x.q, issued = t.issued + x.q
       FROM unnest($1::text[], $2::int[]) AS x(id, q) WHERE t.id = x.id`,
    [items.map((i) => i.ticket_type_id), items.map((i) => i.quantity)],
  );
  const order = await one<OrderRow>(
    c,
    "UPDATE orders SET status = 'paid', paid_at = now(), card_last4 = $2, updated_at = now() WHERE id = $1 RETURNING *",
    [orderId, last4],
  );
  if (!order) throw notFound();
  await sellOrderSeats(c, orderId);
  const tickets: TicketRow[] = [];
  for (const i of items) {
    tickets.push(
      ...(await issueTickets(c, {
        orderId,
        eventId: order.event_id,
        orgId: order.org_id,
        holderEmail: user.email,
        holderName: user.name,
        item: i,
      })),
    );
  }
  await c.query("INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents) VALUES ($1, $2, $3, 'payment', $4)", [
    newId(),
    order.org_id,
    orderId,
    order.total_cents,
  ]);
  const json = orderJson(order, items);
  await enqueueWebhookEvent(c, order.org_id, "order.paid", { order: json }, order.event_id);
  return { kind: "paid", body: { order: json, tickets: ticketsJson(tickets, user.email) } };
}

export const cancelOrder: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  const orderId = pathId(req, "orderId");
  await requireBuyer(ctx.db, orderId, user);
  noBody(req.body);
  const holdSeconds = ctx.config.orderHoldSeconds;
  const result = await withTx(ctx.db, async (c) => {
    const locked = await lockPendingOrder(c, orderId, holdSeconds);
    if (locked.kind === "expired") return locked;
    const order = await one<OrderRow>(
      c,
      "UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = $1 RETURNING *",
      [orderId],
    );
    if (!order) throw notFound();
    await releaseHolds(c, [orderId], holdSeconds);
    const items = (await loadItems(c, [orderId])).get(orderId) ?? [];
    return { kind: "cancelled" as const, body: { order: orderJson(order, items) } };
  });
  if (result.kind === "expired") throw invalidState("expired");
  return result.body;
};
