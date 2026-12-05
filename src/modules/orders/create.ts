import { Type } from "typebox";
import { many, one, pgCode, pgConstraint, type Client, type Pool, type Queryable } from "../../shared/db.ts";
import { ApiError, invalid, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, type Handler } from "../../shared/route.ts";
import { pathId } from "./params.ts";
import type { OrderItemRow, OrderRow, TicketRow, TicketTypeRow } from "../../shared/serialize.ts";
import type { AuthUser } from "../../shared/types.ts";
import { priceTicket, sumOrderMoney } from "../../shared/pricing.ts";
import { parse } from "../../shared/validate.ts";
import { reclaimDueHolds } from "./expiry.ts";
import { mergeLines, orderRequestHash, parseIdempotencyKey, type Line } from "./rules.ts";
import { issueTickets, orderJson, ticketsJson } from "./store.ts";

export const CreateOrderBody = Type.Object({
  items: Type.Array(
    Type.Object({
      ticket_type_id: Type.String({ minLength: 1, maxLength: 255 }),
      quantity: Type.Integer({ minimum: 1 }),
    }),
    { minItems: 1, maxItems: 100 },
  ),
});

interface PublishedEvent {
  id: string;
  org_id: string;
  tax_rate_bps: number;
}

interface StoredResponse {
  status: number;
  body: unknown;
}

interface CreateInput {
  user: AuthUser;
  event: PublishedEvent;
  key: string;
  hash: string;
  lines: Line[];
  holdSeconds: number;
}

export const createOrder: Handler = async (req, reply, ctx) => {
  const user = caller(req);
  const eventId = pathId(req, "eventId");
  const event = await one<PublishedEvent>(ctx.db, "SELECT id, org_id, tax_rate_bps FROM events WHERE id = $1 AND status = 'published'", [eventId]);
  if (!event) throw notFound();
  const key = parseIdempotencyKey(req.headers["idempotency-key"]);
  const body = parse(CreateOrderBody, req.body);
  const lines = mergeLines(body.items);
  const hash = orderRequestHash(event.id, lines);
  const input: CreateInput = { user, event, key, hash, lines, holdSeconds: ctx.config.orderHoldSeconds };
  try {
    const result = await runCreate(ctx.db, input, false);
    return await reply.code(result.status).send(result.body);
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== "sold_out" || !(await hasDueHolds(ctx.db, lines.map((l) => l.ticket_type_id)))) throw err;
  }
  const result = await runCreate(ctx.db, input, true);
  return reply.code(result.status).send(result.body);
};

const RETRYABLE = new Set(["40001", "40P01"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Prepared {
  response: StoredResponse;
  take: { orderId: string; free: boolean } | null;
}

function takeAndCommitSql(c: Client, take: { orderId: string; free: boolean }): string {
  if (!UUID.test(take.orderId)) throw new Error("order id is not a server-generated uuid");
  const counter = take.free ? "issued = t.issued" : "reserved = t.reserved";
  return `UPDATE ticket_types t SET ${counter} + i.quantity
            FROM (SELECT ticket_type_id, quantity FROM order_items WHERE order_id = ${c.escapeLiteral(take.orderId)} ORDER BY ticket_type_id) i
           WHERE t.id = i.ticket_type_id; COMMIT`;
}

async function runCreate(pool: Pool, input: CreateInput, reclaim: boolean): Promise<StoredResponse> {
  for (let attempt = 1; ; attempt++) {
    const c = await pool.connect();
    let open = false;
    try {
      await c.query("BEGIN");
      open = true;
      const prepared = await createOrderTx(c, input, reclaim);
      await c.query(prepared.take ? takeAndCommitSql(c, prepared.take) : "COMMIT");
      open = false;
      return prepared.response;
    } catch (err) {
      if (open) await c.query("ROLLBACK").catch(() => undefined);
      if (pgConstraint(err) === "ticket_types_no_oversell") throw new ApiError("sold_out", "Not enough tickets left");
      if (attempt < 5 && RETRYABLE.has(pgCode(err) ?? "")) continue;
      throw err;
    } finally {
      c.release();
    }
  }
}

async function claimKey(c: Client, userId: string, key: string, hash: string): Promise<StoredResponse | "conflict" | null> {
  for (;;) {
    const claimed = await c.query(
      `INSERT INTO idempotency_keys (user_id, scope, key, request_hash, response_status, response_body)
       VALUES ($1, 'order', $2, $3, 0, 'null'::jsonb) ON CONFLICT DO NOTHING`,
      [userId, key, hash],
    );
    if (claimed.rowCount === 1) return null;
    const prior = await one<{ request_hash: string; response_status: number; response_body: unknown }>(
      c,
      "SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE user_id = $1 AND scope = 'order' AND key = $2",
      [userId, key],
    );
    if (!prior) continue;
    if (prior.request_hash !== hash) return "conflict";
    return { status: prior.response_status, body: prior.response_body };
  }
}

const SALES_CLOSED_SQL = `(now() >= e.starts_at OR (tt.sales_start IS NOT NULL AND now() < tt.sales_start)
                            OR (tt.sales_end IS NOT NULL AND now() >= tt.sales_end))`;

async function hasDueHolds(c: Queryable, ticketTypeIds: readonly string[]): Promise<boolean> {
  const row = await one<{ id: string }>(
    c,
    `SELECT o.id FROM orders o
      WHERE o.status = 'pending' AND o.expires_at <= now()
        AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.ticket_type_id = ANY($1::text[]))
      LIMIT 1`,
    [ticketTypeIds],
  );
  return row !== undefined;
}

type OrderableType = TicketTypeRow & { closed: boolean };

async function loadTypes(c: Client, eventId: string, lines: readonly Line[]): Promise<OrderableType[]> {
  return many<OrderableType>(
    c,
    `SELECT tt.*, ${SALES_CLOSED_SQL} AS closed FROM ticket_types tt JOIN events e ON e.id = tt.event_id
      WHERE tt.id = ANY($1::text[]) AND tt.event_id = $2 ORDER BY tt.id`,
    [lines.map((l) => l.ticket_type_id), eventId],
  );
}

function checkLines(types: readonly OrderableType[], lines: readonly Line[]): Map<string, number> {
  const known = new Set(types.map((t) => t.id));
  for (const l of lines) {
    if (!known.has(l.ticket_type_id)) throw invalid(`Ticket type ${l.ticket_type_id} does not belong to this event`);
  }
  const wanted = new Map(lines.map((l) => [l.ticket_type_id, l.quantity]));
  for (const t of types) {
    if ((wanted.get(t.id) ?? 0) > t.max_per_order) {
      throw new ApiError("max_per_order_exceeded", `At most ${t.max_per_order} tickets of this type per order`);
    }
  }
  return wanted;
}

async function createOrderTx(c: Client, input: CreateInput, reclaim: boolean): Promise<Prepared> {
  const { user, event, key, hash, lines } = input;
  await c.query("SET LOCAL synchronous_commit TO off");
  const replay = await claimKey(c, user.id, key, hash);
  if (replay === "conflict") {
    checkLines(await loadTypes(c, event.id, lines), lines);
    throw new ApiError("idempotency_conflict", "Idempotency-Key was used with a different request");
  }
  if (replay) return { response: replay, take: null };

  const stillOpen = await one<{ id: string }>(c, "SELECT id FROM events WHERE id = $1 AND status = 'published' FOR SHARE", [event.id]);
  if (!stillOpen) throw notFound();

  const ids = lines.map((l) => l.ticket_type_id);
  const types = await loadTypes(c, event.id, lines);
  const wanted = checkLines(types, lines);
  if (types.some((t) => t.closed)) throw new ApiError("sales_closed", "Ticket sales are closed");
  if (reclaim) await reclaimDueHolds(c, ids, input.holdSeconds);

  const priced = types.map((t) => ({ type: t, unit: priceTicket(t, event.tax_rate_bps, null), quantity: wanted.get(t.id) ?? 0 }));
  const items: OrderItemRow[] = priced.map(({ type, unit, quantity }) => ({
    ticket_type_id: type.id,
    quantity,
    unit_price_cents: unit.price_cents,
    unit_discount_cents: unit.discount_cents,
    unit_fee_cents: unit.fee_cents,
    unit_tax_cents: unit.tax_cents,
    seats: null,
  }));
  const money = sumOrderMoney(priced);
  const free = money.total_cents === 0;

  const order = await one<OrderRow>(
    c,
    `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, expires_at, paid_at,
                         subtotal_cents, discount_cents, fees_cents, tax_cents)
     VALUES ($1, $2, $3, $4, $5, $6,
             CASE WHEN $7::boolean THEN NULL ELSE now() + make_interval(secs => $8::double precision) END,
             CASE WHEN $7::boolean THEN now() END, $9, $10, $11, $12)
     RETURNING *`,
    [newId(), user.id, event.id, event.org_id, free ? "paid" : "pending", money.total_cents, free, input.holdSeconds,
     money.subtotal_cents, money.discount_cents, money.fees_cents, money.tax_cents],
  );
  if (!order) throw new Error("order insert returned nothing");
  await c.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents, unit_discount_cents, unit_fee_cents, unit_tax_cents)
     SELECT $1, x.tt, x.q, x.p, x.d, x.f, x.t
       FROM unnest($2::text[], $3::int[], $4::bigint[], $5::bigint[], $6::bigint[], $7::bigint[]) AS x(tt, q, p, d, f, t)`,
    [
      order.id,
      items.map((i) => i.ticket_type_id),
      items.map((i) => i.quantity),
      items.map((i) => i.unit_price_cents),
      items.map((i) => i.unit_discount_cents),
      items.map((i) => i.unit_fee_cents),
      items.map((i) => i.unit_tax_cents),
    ],
  );
  const tickets: TicketRow[] = [];
  if (free) {
    for (const i of items) {
      tickets.push(
        ...(await issueTickets(c, {
          orderId: order.id,
          eventId: event.id,
          orgId: event.org_id,
          holderEmail: user.email,
          holderName: user.name,
          item: i,
        })),
      );
    }
  }
  const json = orderJson(order, items);
  if (free) await enqueueWebhookEvent(c, event.org_id, "order.paid", { order: json }, event.id);
  const response: StoredResponse = { status: 201, body: { order: json, tickets: ticketsJson(tickets, true) } };
  await c.query(
    "UPDATE idempotency_keys SET response_status = $3, response_body = $4::jsonb WHERE user_id = $1 AND scope = 'order' AND key = $2",
    [user.id, key, response.status, JSON.stringify(response.body)],
  );

  return { response, take: { orderId: order.id, free } };
}
