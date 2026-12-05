import { orgAccess, visibleEventsSql } from "../../shared/access.ts";
import { many, type Queryable } from "../../shared/db.ts";
import { notFound } from "../../shared/errors.ts";
import { parsePage, toPage, type Page } from "../../shared/pagination.ts";
import { caller, type Handler } from "../../shared/route.ts";
import { pathId } from "./params.ts";
import { serializeTicket, type OrderRow, type TicketRow } from "../../shared/serialize.ts";
import { expireOrderIfDue } from "./expiry.ts";
import { orderAccess } from "./payment.ts";
import { effectiveStatus } from "./rules.ts";
import { loadItems, loadOrderTickets, orderJson, ticketsJson, type OrderJson } from "./store.ts";

export const getOrder: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  const orderId = pathId(req, "orderId");
  let access = await orderAccess(ctx.db, orderId, user.id);
  if (!access) throw notFound();
  if (effectiveStatus(access.order, Date.now()) !== access.order.status) {
    await expireOrderIfDue(ctx.db, orderId, ctx.config.orderHoldSeconds);
    access = await orderAccess(ctx.db, orderId, user.id);
    if (!access) throw notFound();
  }
  const [items, tickets] = await Promise.all([loadItems(ctx.db, [orderId]), loadOrderTickets(ctx.db, orderId)]);
  return { order: orderJson(access.order, items.get(orderId) ?? []), tickets: ticketsJson(tickets, access.buyer) };
};

async function orderPage(db: Queryable, sql: string, params: unknown[], query: unknown, scope: string): Promise<Page<OrderJson>> {
  const page = parsePage(query, scope);
  const n = params.length;
  const rows = await many<OrderRow & { seq: number }>(db, `${sql} AND o.seq > $${n + 1} ORDER BY o.seq LIMIT $${n + 2}`, [
    ...params,
    page.afterSeq,
    page.limit + 1,
  ]);
  const items = await loadItems(
    db,
    rows.slice(0, page.limit).map((r) => r.id),
  );
  const now = Date.now();
  return toPage(rows, page, scope, (r) => orderJson(r, items.get(r.id) ?? [], now));
}

export const listMyOrders: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  return orderPage(ctx.db, "SELECT o.* FROM orders o WHERE o.user_id = $1", [user.id], req.query, `me-orders:${user.id}`);
};

export const listOrgOrders: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  const orgId = pathId(req, "orgId");
  const access = await orgAccess(ctx.db, orgId, user.id);
  const params: unknown[] = [orgId];
  const visible = visibleEventsSql(access, "e.team_id", params);
  const sql = `SELECT o.* FROM orders o JOIN events e ON e.id = o.event_id WHERE o.org_id = $1 AND ${visible}`;
  return orderPage(ctx.db, sql, params, req.query, `org-orders:${orgId}`);
};

export const listMyTickets: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  const scope = `me-tickets:${user.id}`;
  const page = parsePage(req.query, scope);
  const rows = await many<TicketRow & { seq: number }>(
    ctx.db,
    "SELECT * FROM tickets WHERE lower(holder_email) = lower($1) AND seq > $2 ORDER BY seq LIMIT $3",
    [user.email, page.afterSeq, page.limit + 1],
  );
  return toPage(rows, page, scope, serializeTicket);
};
