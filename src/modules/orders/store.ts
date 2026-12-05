import { many, one, type Queryable } from "../../shared/db.ts";
import { newId, newTicketCode } from "../../shared/ids.ts";
import {
  serializeOrder,
  serializeTicket,
  serializeTicketNoCode,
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
    `SELECT order_id, ticket_type_id, quantity, unit_price_cents FROM order_items
      WHERE order_id = ANY($1::text[]) ORDER BY order_id, ticket_type_id`,
    [orderIds],
  );
  for (const r of rows) {
    const list = byOrder.get(r.order_id) ?? [];
    list.push({ ticket_type_id: r.ticket_type_id, quantity: r.quantity, unit_price_cents: r.unit_price_cents });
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

export function ticketsJson(tickets: readonly TicketRow[], withCode: boolean): ReturnType<typeof serializeTicketNoCode>[] {
  return tickets.map((t) => (withCode ? serializeTicket(t) : serializeTicketNoCode(t)));
}

export interface TicketIssue {
  orderId: string;
  ticketTypeId: string;
  eventId: string;
  orgId: string;
  holderEmail: string;
  holderName: string;
  priceCents: number;
  count: number;
}

/** Inserts the ticket rows only: the caller moves the ticket type's `issued` counter under its row lock. */
export async function issueTickets(db: Queryable, t: TicketIssue): Promise<TicketRow[]> {
  const ids: string[] = [];
  const codes: string[] = [];
  for (let i = 0; i < t.count; i++) {
    ids.push(newId());
    codes.push(newTicketCode());
  }
  return many<TicketRow>(
    db,
    `INSERT INTO tickets (id, order_id, ticket_type_id, event_id, org_id, holder_email, holder_name, code, price_cents)
     SELECT x.id, $3, $4, $5, $6, $7, $8, x.code, $9 FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS x(id, code, n)
      ORDER BY x.n
     RETURNING *`,
    [ids, codes, t.orderId, t.ticketTypeId, t.eventId, t.orgId, t.holderEmail, t.holderName, t.priceCents],
  );
}
