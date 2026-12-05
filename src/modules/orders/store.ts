import { many, one, type Queryable } from "../../shared/db.ts";
import { newId, newTicketCode } from "../../shared/ids.ts";
import type {
  serializeTicketNoCode} from "../../shared/serialize.ts";
import {
  ORDER_ITEM_COLUMNS,
  serializeOrder,
  serializeTicketFor,
  type OrderItemRow,
  type OrderRow,
  type TicketRow,
} from "../../shared/serialize.ts";
import { effectiveStatus } from "./rules.ts";

export type OrderJson = ReturnType<typeof serializeOrder>;

export async function loadItems(db: Queryable, orderIds: readonly string[]): Promise<Map<string, OrderItemRow[]>> {
  const byOrder = new Map<string, OrderItemRow[]>();
  if (orderIds.length === 0) return byOrder;
  const rows = await many<OrderItemRow & { order_id: string }>(
    db,
    `SELECT order_id, ${ORDER_ITEM_COLUMNS} FROM order_items
      WHERE order_id = ANY($1::text[]) ORDER BY order_id, ticket_type_id`,
    [orderIds],
  );
  for (const r of rows) {
    const list = byOrder.get(r.order_id) ?? [];
    list.push({
      ticket_type_id: r.ticket_type_id,
      quantity: r.quantity,
      unit_price_cents: r.unit_price_cents,
      unit_discount_cents: r.unit_discount_cents,
      unit_fee_cents: r.unit_fee_cents,
      unit_tax_cents: r.unit_tax_cents,
      seats: r.seats,
    });
    byOrder.set(r.order_id, list);
  }
  return byOrder;
}

export function orderJson(o: OrderRow, items: OrderItemRow[], nowMs = Date.now()): OrderJson {
  return serializeOrder({ ...o, status: effectiveStatus(o, nowMs) }, items);
}

export async function loadOrderJson(db: Queryable, orderId: string): Promise<OrderJson> {
  const order = await one<OrderRow>(db, "SELECT * FROM orders WHERE id = $1", [orderId]);
  if (!order) throw new Error(`order ${orderId} vanished`);
  const items = await loadItems(db, [orderId]);
  return orderJson(order, items.get(orderId) ?? []);
}

export async function loadOrderTickets(db: Queryable, orderId: string): Promise<TicketRow[]> {
  return many<TicketRow>(db, "SELECT * FROM tickets WHERE order_id = $1 ORDER BY seq", [orderId]);
}

export async function loadTicketsByOrder(db: Queryable, orderIds: readonly string[]): Promise<Map<string, TicketRow[]>> {
  const byOrder = new Map<string, TicketRow[]>();
  if (orderIds.length === 0) return byOrder;
  const rows = await many<TicketRow>(db, "SELECT * FROM tickets WHERE order_id = ANY($1::text[]) ORDER BY seq", [orderIds]);
  for (const t of rows) {
    if (t.order_id === null) continue;
    const list = byOrder.get(t.order_id) ?? [];
    list.push(t);
    byOrder.set(t.order_id, list);
  }
  return byOrder;
}

export function ticketsJson(tickets: readonly TicketRow[], callerEmail: string): ReturnType<typeof serializeTicketNoCode>[] {
  return tickets.map((t) => serializeTicketFor(callerEmail, t));
}

export interface TicketIssue {
  orderId: string;
  eventId: string;
  orgId: string;
  holderEmail: string;
  holderName: string;
  item: OrderItemRow;
}

/**
 * Inserts one ticket per unit of the order item, copying the item's stored unit price, discount, fee and tax
 * (ADR 0006) and, for a seated line, one label per ticket in the item's order. The caller moves the ticket
 * type's `issued` counter under its row lock.
 */
export async function issueTickets(db: Queryable, t: TicketIssue): Promise<TicketRow[]> {
  const ids: string[] = [];
  const codes: string[] = [];
  const seats: (string | null)[] = [];
  for (let i = 0; i < t.item.quantity; i++) {
    ids.push(newId());
    codes.push(newTicketCode());
    seats.push(t.item.seats?.[i] ?? null);
  }
  const unit = t.item;
  return many<TicketRow>(
    db,
    `INSERT INTO tickets (id, order_id, ticket_type_id, event_id, org_id, holder_email, holder_name, code,
                          price_cents, price_paid_cents, fee_cents, tax_cents, seat)
     SELECT x.id, $4, $5, $6, $7, $8, $9, x.code, $10::bigint, $10::bigint - $11::bigint, $12::bigint, $13::bigint, x.seat
       FROM unnest($1::text[], $2::text[], $3::text[]) WITH ORDINALITY AS x(id, code, seat, n)
      ORDER BY x.n
     RETURNING *`,
    [ids, codes, seats, t.orderId, t.item.ticket_type_id, t.eventId, t.orgId, t.holderEmail, t.holderName,
     unit.unit_price_cents, unit.unit_discount_cents, unit.unit_fee_cents, unit.unit_tax_cents],
  );
}
