import { Type } from "typebox";
import { many, one, withTx, type Client } from "../../shared/db.ts";
import { ApiError, invalid, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, type Handler } from "../../shared/route.ts";
import { pathId } from "./params.ts";
import type { OrderItemRow, OrderRow, TicketRow, TicketTypeRow } from "../../shared/serialize.ts";
import type { AuthUser } from "../../shared/types.ts";
import { parse } from "../../shared/validate.ts";
import { expireLockedOrders, lockDueOrders } from "./expiry.ts";
import { lockTicketTypes } from "./inventory.ts";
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
  const event = await one<PublishedEvent>(ctx.db, "SELECT id, org_id FROM events WHERE id = $1 AND status = 'published'", [eventId]);
  if (!event) throw notFound();
  const key = parseIdempotencyKey(req.headers["idempotency-key"]);
  const body = parse(CreateOrderBody, req.body);
  const lines = mergeLines(body.items);
  const hash = orderRequestHash(event.id, lines);
  const result = await withTx(ctx.db, (c) =>
    createOrderTx(c, { user, event, key, hash, lines, holdSeconds: ctx.config.orderHoldSeconds }),
  );
  return reply.code(result.status).send(result.body);
};

async function claimKey(c: Client, userId: string, key: string, hash: string): Promise<StoredResponse | null> {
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
    if (prior.request_hash !== hash) throw new ApiError("idempotency_conflict", "Idempotency-Key was used with a different request");
    return { status: prior.response_status, body: prior.response_body };
  }
}

async function createOrderTx(c: Client, input: CreateInput): Promise<StoredResponse> {
  const { user, event, key, hash, lines } = input;
  const replay = await claimKey(c, user.id, key, hash);
  if (replay) return replay;

  const stillOpen = await one<{ id: string }>(c, "SELECT id FROM events WHERE id = $1 AND status = 'published' FOR SHARE", [event.id]);
  if (!stillOpen) throw notFound();

  const ids = lines.map((l) => l.ticket_type_id);
  const types = new Map(
    (await many<TicketTypeRow>(c, "SELECT * FROM ticket_types WHERE id = ANY($1::text[]) AND event_id = $2", [ids, event.id])).map((t) => [
      t.id,
      t,
    ]),
  );
  for (const l of lines) {
    if (!types.has(l.ticket_type_id)) throw invalid(`Ticket type ${l.ticket_type_id} does not belong to this event`);
  }
  for (const l of lines) {
    const t = types.get(l.ticket_type_id);
    if (t && l.quantity > t.max_per_order) {
      throw new ApiError("max_per_order_exceeded", `At most ${t.max_per_order} tickets of this type per order`);
    }
  }

  const due = await lockDueOrders(c, ids);
  const dueTypes = due.length
    ? (await many<{ ticket_type_id: string }>(c, "SELECT DISTINCT ticket_type_id FROM order_items WHERE order_id = ANY($1::text[])", [due])).map(
        (r) => r.ticket_type_id,
      )
    : [];
  await lockTicketTypes(c, [...ids, ...dueTypes]);
  await expireLockedOrders(c, due, input.holdSeconds);

  const window = await many<{ id: string; closed: boolean }>(
    c,
    `SELECT tt.id, (now() >= e.starts_at OR (tt.sales_start IS NOT NULL AND now() < tt.sales_start)
                    OR (tt.sales_end IS NOT NULL AND now() >= tt.sales_end)) AS closed
       FROM ticket_types tt JOIN events e ON e.id = tt.event_id WHERE tt.id = ANY($1::text[])`,
    [ids],
  );
  if (window.some((w) => w.closed)) throw new ApiError("sales_closed", "Ticket sales are closed");

  const locked = await many<TicketTypeRow>(c, "SELECT * FROM ticket_types WHERE id = ANY($1::text[])", [ids]);
  const fresh = new Map(locked.map((t) => [t.id, t]));
  for (const l of lines) {
    const t = fresh.get(l.ticket_type_id);
    if (!t || t.quantity - t.reserved - t.issued < l.quantity) throw new ApiError("sold_out", "Not enough tickets left");
  }

  const items: OrderItemRow[] = lines.map((l) => ({
    ticket_type_id: l.ticket_type_id,
    quantity: l.quantity,
    unit_price_cents: fresh.get(l.ticket_type_id)?.price_cents ?? 0,
  }));
  const total = items.reduce((sum, i) => sum + i.quantity * i.unit_price_cents, 0);
  const free = total === 0;

  const order = await one<OrderRow>(
    c,
    `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, expires_at, paid_at)
     VALUES ($1, $2, $3, $4, $5, $6,
             CASE WHEN $7::boolean THEN NULL ELSE now() + make_interval(secs => $8::double precision) END,
             CASE WHEN $7::boolean THEN now() END)
     RETURNING *`,
    [newId(), user.id, event.id, event.org_id, free ? "paid" : "pending", total, free, input.holdSeconds],
  );
  if (!order) throw new Error("order insert returned nothing");
  await c.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents)
     SELECT $1, x.tt, x.q, x.p FROM unnest($2::text[], $3::int[], $4::bigint[]) AS x(tt, q, p)`,
    [order.id, items.map((i) => i.ticket_type_id), items.map((i) => i.quantity), items.map((i) => i.unit_price_cents)],
  );
  await c.query(
    free
      ? "UPDATE ticket_types t SET issued = t.issued + x.q FROM unnest($1::text[], $2::int[]) AS x(id, q) WHERE t.id = x.id"
      : "UPDATE ticket_types t SET reserved = t.reserved + x.q FROM unnest($1::text[], $2::int[]) AS x(id, q) WHERE t.id = x.id",
    [items.map((i) => i.ticket_type_id), items.map((i) => i.quantity)],
  );

  const tickets: TicketRow[] = [];
  if (free) {
    for (const i of items) {
      tickets.push(
        ...(await issueTickets(c, {
          orderId: order.id,
          ticketTypeId: i.ticket_type_id,
          eventId: event.id,
          orgId: event.org_id,
          holderEmail: user.email,
          holderName: user.name,
          priceCents: i.unit_price_cents,
          count: i.quantity,
        })),
      );
    }
  }
  const json = orderJson(order, items);
  if (free) await enqueueWebhookEvent(c, event.org_id, "order.paid", { order: json });

  const response: StoredResponse = { status: 201, body: { order: json, tickets: ticketsJson(tickets, true) } };
  await c.query(
    "UPDATE idempotency_keys SET response_status = $3, response_body = $4::jsonb WHERE user_id = $1 AND scope = 'order' AND key = $2",
    [user.id, key, response.status, JSON.stringify(response.body)],
  );
  return response;
}
