import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { requireMember, requireOwner } from "../../shared/access.ts";
import { many, one, withTx, type Client } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, pathParams, type AppContext } from "../../shared/route.ts";
import { serializeRefund, type OrderRow, type RefundRow } from "../../shared/serialize.ts";
import type { TicketStatus } from "../../shared/types.ts";
import { parse } from "../../shared/validate.ts";
import { releaseUnits } from "../orders/inventory.ts";
import { ORDER_COLUMNS, serializeOrders } from "./order-view.ts";
import { assertOrderRefundable, idempotencyKey, planRefund, refundRequestHash, selectTickets, uniqueIds } from "./rules.ts";

export const RefundBody = Type.Object({
  ticket_ids: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 10_000 }),
});

interface StoredResponse {
  status: number;
  body: unknown;
}

interface TicketLockRow {
  id: string;
  ticket_type_id: string;
  status: TicketStatus;
  price_cents: number;
}

/** POST /api/orgs/:orgId/orders/:orderId/refunds. Checks run in the spec's order: 404 (membership, then
 * the order in this org), 403 (owner only), 400 (body and key), then the order and its tickets under lock. */
export async function refundHandler(req: FastifyRequest, reply: FastifyReply, ctx: AppContext): Promise<unknown> {
  const user = caller(req);
  const { orgId = "", orderId = "" } = pathParams(req);
  const role = await requireMember(ctx.db, orgId, user.id);
  const exists = await one(ctx.db, "SELECT 1 FROM orders WHERE id = $1 AND org_id = $2", [orderId, orgId]);
  if (!exists) throw notFound();
  requireOwner(role);
  const body = parse(RefundBody, req.body);
  const key = idempotencyKey(req.headers["idempotency-key"]);
  const ticketIds = uniqueIds(body.ticket_ids);

  const result = await withTx(ctx.db, (client) => refundInTx(client, { userId: user.id, orgId, orderId, key, ticketIds }));
  return reply.code(result.status).send(result.body);
}

interface RefundRequest {
  userId: string;
  orgId: string;
  orderId: string;
  key: string;
  ticketIds: string[];
}

async function refundInTx(client: Client, r: RefundRequest): Promise<StoredResponse> {
  const order = await one<OrderRow>(client, `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1 AND org_id = $2 FOR NO KEY UPDATE`, [r.orderId, r.orgId]);
  if (!order) throw notFound();
  assertOrderRefundable(order.status);

  const found = await many<TicketLockRow>(
    client,
    `SELECT id, ticket_type_id, status, price_cents FROM tickets
      WHERE order_id = $1 AND id = ANY($2::text[]) ORDER BY id FOR NO KEY UPDATE`,
    [r.orderId, r.ticketIds],
  );
  const tickets = selectTickets(r.ticketIds, found);

  const replay = await claimKey(client, r.userId, r.key, refundRequestHash(r.orderId, r.ticketIds));
  if (replay) return replay;

  const plan = planRefund(tickets);
  const typeIds = plan.unitsByType.map(([id]) => id);
  await client.query("SELECT id FROM ticket_types WHERE id = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE", [typeIds]);
  await client.query("UPDATE tickets SET status = 'void' WHERE id = ANY($1::text[])", [plan.ticketIds]);
  for (const [ticketTypeId, units] of plan.unitsByType) {
    await client.query("UPDATE ticket_types SET issued = issued - $2 WHERE id = $1", [ticketTypeId, units]);
    await releaseUnits(client, ticketTypeId, units);
  }

  const refund = await one<RefundRow>(
    client,
    "INSERT INTO refunds (id, org_id, order_id, amount_cents) VALUES ($1, $2, $3, $4) RETURNING id, order_id, amount_cents, created_at",
    [newId(), r.orgId, r.orderId, plan.amountCents],
  );
  if (!refund) throw new Error("refund insert returned no row");
  await client.query("INSERT INTO refund_tickets (ticket_id, refund_id) SELECT unnest($1::text[]), $2", [plan.ticketIds, refund.id]);
  await client.query("INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents) VALUES ($1, $2, $3, 'refund', $4)", [
    newId(),
    r.orgId,
    r.orderId,
    plan.amountCents,
  ]);
  const updated = await one<OrderRow>(
    client,
    `UPDATE orders SET updated_at = now(),
            status = CASE WHEN EXISTS (SELECT 1 FROM tickets WHERE order_id = $1 AND status <> 'void')
                          THEN 'partially_refunded' ELSE 'refunded' END
      WHERE id = $1 RETURNING ${ORDER_COLUMNS}`,
    [r.orderId],
  );
  if (!updated) throw new Error("order update returned no row");
  const orderJson = (await serializeOrders(client, [updated])).get(updated.id);
  await enqueueWebhookEvent(client, r.orgId, "order.refunded", { order: orderJson }, updated.event_id);

  const response: StoredResponse = { status: 201, body: { refund: serializeRefund(refund, plan.ticketIds), order: orderJson } };
  await client.query(
    "UPDATE idempotency_keys SET response_status = $4, response_body = $5::jsonb WHERE user_id = $1 AND scope = 'refund' AND key = $2 AND request_hash = $3",
    [r.userId, r.key, refundRequestHash(r.orderId, r.ticketIds), response.status, JSON.stringify(response.body)],
  );
  return response;
}

/**
 * Take the key for this request, or return what it already answered. The row is written in this
 * transaction, so a request that fails rolls it back and the key stays unused. A concurrent request
 * with the same key waits on the primary key until this one commits or rolls back.
 */
async function claimKey(client: Client, userId: string, key: string, hash: string): Promise<StoredResponse | null> {
  const claimed = await one(
    client,
    `INSERT INTO idempotency_keys (user_id, scope, key, request_hash, response_status, response_body)
     VALUES ($1, 'refund', $2, $3, 0, 'null'::jsonb) ON CONFLICT DO NOTHING RETURNING 1`,
    [userId, key, hash],
  );
  if (claimed) return null;
  const prior = await one<{ request_hash: string; response_status: number; response_body: unknown }>(
    client,
    "SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE user_id = $1 AND scope = 'refund' AND key = $2",
    [userId, key],
  );
  if (!prior || prior.request_hash !== hash || prior.response_status === 0) {
    throw new ApiError("idempotency_conflict", "This Idempotency-Key was used with a different request");
  }
  return { status: prior.response_status, body: prior.response_body };
}
