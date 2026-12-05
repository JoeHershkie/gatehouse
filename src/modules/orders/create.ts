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
import { claimRedemption, findUsablePromo, promoCovers, type UsablePromo } from "../promos/redeem.ts";
import { holdSeats, MAX_SEATS_PER_TYPE, seatLabelsByType } from "../seats/hold.ts";
import { reclaimDueHolds, type DuePromo } from "./expiry.ts";
import { lockTicketTypes } from "./inventory.ts";
import { mergeLines, orderRequestHash, parseIdempotencyKey, PROMO_CODE_SHAPE, type Line } from "./rules.ts";
import { issueTickets, orderJson, ticketsJson } from "./store.ts";

const MAX_ORDER_LINES = 10_000;

export const CreateOrderBody = Type.Object({
  items: Type.Array(
    Type.Object({
      ticket_type_id: Type.String({ minLength: 1, maxLength: 255 }),
      quantity: Type.Optional(Type.Integer({ minimum: 1 })),
      seats: Type.Optional(Type.Array(Type.String({ pattern: "^[A-Za-z0-9-]{1,10}$" }), { minItems: 1, maxItems: MAX_SEATS_PER_TYPE })),
    }),
    { minItems: 1, maxItems: MAX_ORDER_LINES },
  ),
  promo_code: Type.Optional(Type.Union([Type.String(), Type.Null()])),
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
  promoCode: string | null;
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
  const promoCode = body.promo_code ?? null;
  if (promoCode !== null && !PROMO_CODE_SHAPE.test(promoCode)) throw new ApiError("invalid_promo_code", "Promo code is not valid for this order");
  const hash = orderRequestHash(event.id, lines, promoCode);
  const input: CreateInput = { user, event, key, hash, lines, promoCode, holdSeconds: ctx.config.orderHoldSeconds };
  try {
    const result = await runCreate(ctx.db, input, false);
    return await reply.code(result.status).send(result.body);
  } catch (err) {
    if (!(err instanceof ApiError) || !FREED_BY_EXPIRY.has(err.code)) throw err;
    if (!(await hasDueHolds(ctx.db, lines.map((l) => l.ticket_type_id), duePromo(input)))) throw err;
  }
  const result = await runCreate(ctx.db, input, true);
  return reply.code(result.status).send(result.body);
};

const RETRYABLE = new Set(["40001", "40P01"]);
const FREED_BY_EXPIRY = new Set(["sold_out", "seat_unavailable", "promo_code_exhausted", "promo_code_already_used"]);

function duePromo(input: CreateInput): DuePromo | null {
  return input.promoCode === null ? null : { eventId: input.event.id, code: input.promoCode };
}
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

async function hasDueHolds(c: Queryable, ticketTypeIds: readonly string[], promo: DuePromo | null): Promise<boolean> {
  const row = await one<{ id: string }>(
    c,
    `SELECT o.id FROM orders o
      WHERE o.status = 'pending' AND o.expires_at <= now()
        AND (EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.ticket_type_id = ANY($1::text[]))
             OR (o.event_id = $2 AND o.promo_code = upper($3)))
      LIMIT 1`,
    [ticketTypeIds, promo?.eventId ?? null, promo?.code ?? null],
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

interface CheckedOrder {
  types: OrderableType[];
  lines: Line[];
}

function checkLines(types: readonly OrderableType[], lines: readonly Line[]): void {
  const byId = new Map(types.map((t) => [t.id, t]));
  for (const l of lines) {
    const t = byId.get(l.ticket_type_id);
    if (!t) throw invalid(`Ticket type ${l.ticket_type_id} does not belong to this event`);
    if (t.seated && l.seats === null) throw invalid(`Ticket type ${t.id} is seated: send seats instead of quantity`);
    if (!t.seated && l.seats !== null) throw invalid(`Ticket type ${t.id} is not seated: send quantity instead of seats`);
  }
}

async function resolveSeats(c: Client, lines: readonly Line[]): Promise<Line[]> {
  const out: Line[] = [];
  for (const l of lines) {
    if (l.seats === null) {
      out.push(l);
      continue;
    }
    const known = await seatLabelsByType(c, l.ticket_type_id, l.seats);
    const seats = l.seats.map((s) => known.get(s.toLowerCase()));
    if (seats.some((s) => s === undefined)) throw invalid(`Unknown seat for ticket type ${l.ticket_type_id}`);
    out.push({ ...l, seats: seats.filter((s): s is string => s !== undefined) });
  }
  return out;
}

function checkMaxPerOrder(types: readonly OrderableType[], lines: readonly Line[]): void {
  const wanted = new Map(lines.map((l) => [l.ticket_type_id, l.quantity]));
  for (const t of types) {
    if ((wanted.get(t.id) ?? 0) > t.max_per_order) {
      throw new ApiError("max_per_order_exceeded", `At most ${t.max_per_order} tickets of this type per order`);
    }
  }
}

async function checkOrder(c: Client, eventId: string, lines: readonly Line[]): Promise<CheckedOrder> {
  const types = await loadTypes(c, eventId, lines);
  checkLines(types, lines);
  const resolved = await resolveSeats(c, lines);
  checkMaxPerOrder(types, resolved);
  return { types, lines: resolved };
}

async function usablePromo(c: Client, eventId: string, code: string | null, lines: readonly Line[]): Promise<UsablePromo | null> {
  if (code === null) return null;
  return findUsablePromo(
    c,
    eventId,
    code,
    lines.map((l) => l.ticket_type_id),
  );
}

async function createOrderTx(c: Client, input: CreateInput, reclaim: boolean): Promise<Prepared> {
  const { user, event, key, hash } = input;
  await c.query("SET LOCAL synchronous_commit TO off");
  const replay = await claimKey(c, user.id, key, hash);
  if (replay === "conflict") {
    const checked = await checkOrder(c, event.id, input.lines);
    await usablePromo(c, event.id, input.promoCode, checked.lines);
    throw new ApiError("idempotency_conflict", "Idempotency-Key was used with a different request");
  }
  if (replay) return { response: replay, take: null };

  const stillOpen = await one<{ id: string }>(c, "SELECT id FROM events WHERE id = $1 AND status = 'published' FOR SHARE", [event.id]);
  if (!stillOpen) throw notFound();

  const { types, lines } = await checkOrder(c, event.id, input.lines);
  const ids = lines.map((l) => l.ticket_type_id);
  if (reclaim) await reclaimDueHolds(c, ids, input.holdSeconds, duePromo(input));
  if (input.promoCode !== null || lines.some((l) => l.seats !== null)) await lockTicketTypes(c, ids);
  const promo = await usablePromo(c, event.id, input.promoCode, lines);
  if (types.some((t) => t.closed)) throw new ApiError("sales_closed", "Ticket sales are closed");

  const lineByType = new Map(lines.map((l) => [l.ticket_type_id, l]));
  const priced = types.map((t) => {
    const line = lineByType.get(t.id);
    if (!line) throw new Error(`no line for ticket type ${t.id}`);
    const discount = promo && promoCovers(promo, t.id) ? promo.discount : null;
    return { type: t, line, unit: priceTicket(t, event.tax_rate_bps, discount), quantity: line.quantity };
  });
  const money = sumOrderMoney(priced);
  const free = money.total_cents === 0;

  const order = await one<OrderRow>(
    c,
    `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, expires_at, paid_at,
                         subtotal_cents, discount_cents, fees_cents, tax_cents, promo_code_id, promo_code)
     VALUES ($1, $2, $3, $4, $5, $6,
             CASE WHEN $7::boolean THEN NULL ELSE now() + make_interval(secs => $8::double precision) END,
             CASE WHEN $7::boolean THEN now() END, $9, $10, $11, $12, $13, $14)
     RETURNING *`,
    [newId(), user.id, event.id, event.org_id, free ? "paid" : "pending", money.total_cents, free, input.holdSeconds,
     money.subtotal_cents, money.discount_cents, money.fees_cents, money.tax_cents, promo?.id ?? null, promo?.code ?? null],
  );
  if (!order) throw new Error("order insert returned nothing");
  if (promo) await claimRedemption(c, promo, user.id, order.id);

  const items: OrderItemRow[] = [];
  for (const { type, line, unit } of priced) {
    const seats = line.seats === null ? null : await holdSeats(c, order.id, type.id, line.seats, free ? "sold" : "held");
    items.push({
      ticket_type_id: type.id,
      quantity: line.quantity,
      unit_price_cents: unit.price_cents,
      unit_discount_cents: unit.discount_cents,
      unit_fee_cents: unit.fee_cents,
      unit_tax_cents: unit.tax_cents,
      seats,
    });
  }
  await c.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents, unit_discount_cents, unit_fee_cents, unit_tax_cents, seats)
     SELECT $1, x.tt, x.q, x.p, x.d, x.f, x.t, CASE WHEN x.s = 'null'::jsonb THEN NULL
                                                ELSE ARRAY(SELECT a.e FROM jsonb_array_elements_text(x.s) WITH ORDINALITY AS a(e, n) ORDER BY a.n) END
       FROM unnest($2::text[], $3::int[], $4::bigint[], $5::bigint[], $6::bigint[], $7::bigint[], $8::jsonb[]) AS x(tt, q, p, d, f, t, s)`,
    [
      order.id,
      items.map((i) => i.ticket_type_id),
      items.map((i) => i.quantity),
      items.map((i) => i.unit_price_cents),
      items.map((i) => i.unit_discount_cents),
      items.map((i) => i.unit_fee_cents),
      items.map((i) => i.unit_tax_cents),
      items.map((i) => JSON.stringify(i.seats)),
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
  const response: StoredResponse = { status: 201, body: { order: json, tickets: ticketsJson(tickets, user.email) } };
  await c.query(
    "UPDATE idempotency_keys SET response_status = $3, response_body = $4::jsonb WHERE user_id = $1 AND scope = 'order' AND key = $2",
    [user.id, key, response.status, JSON.stringify(response.body)],
  );

  return { response, take: { orderId: order.id, free } };
}
