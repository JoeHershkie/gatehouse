import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { many, one, withTx, type Pool, type Queryable } from "../../../src/shared/db.ts";
import { newId, newTicketCode } from "../../../src/shared/ids.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import type { EventRow, OrgRow, TicketTypeRow, UserRow } from "../../../src/shared/serialize.ts";

export async function startApp(db: Pool): Promise<FastifyInstance> {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  return buildApp({ db, config: { ...loadConfig(), logLevel: "silent" } }, await loadModules());
}

export interface World {
  owner: UserRow;
  ownerToken: string;
  staffToken: string;
  buyer: UserRow;
  buyerToken: string;
  outsiderToken: string;
  org: OrgRow;
  event: EventRow;
  tt: TicketTypeRow;
}

/** An org with an owner, a staff member, a buyer and an outsider, one published event and one ticket type. */
export async function buildWorld(db: Pool, o: { priceCents?: number; quantity?: number } = {}): Promise<World> {
  const owner = await buildUser(db, { name: "Owner" });
  const staff = await buildUser(db, { name: "Staff" });
  const buyer = await buildUser(db, { name: "Buyer" });
  const outsider = await buildUser(db, { name: "Outsider" });
  const org = await buildOrg(db, owner);
  await addMember(db, org.id, staff.id, "staff");
  const event = await buildEvent(db, org.id);
  const tt = await buildTicketType(db, event.id, { priceCents: o.priceCents ?? 2500, quantity: o.quantity ?? 100 });
  return {
    owner,
    ownerToken: await issueToken(db, owner.id),
    staffToken: await issueToken(db, staff.id),
    buyer,
    buyerToken: await issueToken(db, buyer.id),
    outsiderToken: await issueToken(db, outsider.id),
    org,
    event,
    tt,
  };
}

/** A webhook row subscribed to every event type, so tests can read what the outbox received. */
export async function subscribeAll(db: Queryable, orgId: string): Promise<void> {
  await db.query(
    `INSERT INTO webhooks (id, org_id, url, event_types, secret)
     VALUES ($1, $2, 'https://hooks.example.test/in', ARRAY['order.paid','order.refunded','ticket.checked_in','waitlist.promoted','event.cancelled'], 'test-secret')`,
    [newId(), orgId],
  );
}

export interface PaidOrder {
  id: string;
  ticketIds: string[];
  totalCents: number;
}

/**
 * What a successful payment leaves behind, written the way the orders lane's payment does it: the ticket
 * type row locked, `issued` raised, the order paid, one ticket per unit and one payment ledger entry.
 */
export async function buildPaidOrder(db: Pool, w: { org: OrgRow; event: EventRow; tt: TicketTypeRow; buyer: UserRow }, quantity: number): Promise<PaidOrder> {
  return withTx(db, async (c) => {
    const tt = await one<{ price_cents: number }>(c, "SELECT price_cents FROM ticket_types WHERE id = $1 FOR NO KEY UPDATE", [w.tt.id]);
    const price = tt?.price_cents ?? 0;
    await c.query("UPDATE ticket_types SET issued = issued + $2 WHERE id = $1", [w.tt.id, quantity]);
    const id = newId();
    const total = price * quantity;
    await c.query(
      `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, subtotal_cents, card_last4, paid_at)
       VALUES ($1, $2, $3, $4, 'paid', $5, $5, '4242', now())`,
      [id, w.buyer.id, w.event.id, w.org.id, total],
    );
    await c.query("INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents) VALUES ($1, $2, $3, $4)", [id, w.tt.id, quantity, price]);
    const ticketIds = Array.from({ length: quantity }, () => newId());
    await c.query(
      `INSERT INTO tickets (id, order_id, ticket_type_id, event_id, org_id, holder_email, holder_name, code, price_cents, price_paid_cents)
       SELECT t.id, $2, $3, $4, $5, $6, $7, t.code, $8, $8 FROM unnest($1::text[], $9::text[]) AS t(id, code)`,
      [ticketIds, id, w.tt.id, w.event.id, w.org.id, w.buyer.email, w.buyer.name, price, ticketIds.map(() => newTicketCode())],
    );
    if (total > 0) {
      await c.query("INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents) VALUES ($1, $2, $3, 'payment', $4)", [newId(), w.org.id, id, total]);
    }
    return { id, ticketIds, totalCents: total };
  });
}

/** A pending order holding `quantity` units, as order creation leaves it. */
export async function buildPendingOrder(db: Pool, w: { org: OrgRow; event: EventRow; tt: TicketTypeRow; buyer: UserRow }, quantity: number): Promise<string> {
  return withTx(db, async (c) => {
    await c.query("SELECT 1 FROM ticket_types WHERE id = $1 FOR NO KEY UPDATE", [w.tt.id]);
    await c.query("UPDATE ticket_types SET reserved = reserved + $2 WHERE id = $1", [w.tt.id, quantity]);
    const id = newId();
    await c.query(
      `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, subtotal_cents, expires_at)
       VALUES ($1, $2, $3, $4, 'pending', $5, $5, now() + interval '10 minutes')`,
      [id, w.buyer.id, w.event.id, w.org.id, w.tt.price_cents * quantity],
    );
    await c.query("INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents) VALUES ($1, $2, $3, $4)", [id, w.tt.id, quantity, w.tt.price_cents]);
    return id;
  });
}

export async function counters(db: Queryable, ttId: string): Promise<{ reserved: number; issued: number }> {
  const row = await one<{ reserved: number; issued: number }>(db, "SELECT reserved, issued FROM ticket_types WHERE id = $1", [ttId]);
  if (!row) throw new Error("no ticket type");
  return row;
}

export async function outbox(db: Queryable, orgId: string): Promise<{ type: string; payload: { data: Record<string, unknown> } }[]> {
  return many(db, "SELECT type, payload FROM webhook_deliveries WHERE org_id = $1 ORDER BY seq", [orgId]);
}

let purchaseSeq = 0;

/** Buy and pay through the orders lane's routes, as an attendee would. */
export async function buyAndPay(app: FastifyInstance, w: World, quantity: number, token = w.buyerToken): Promise<PaidOrder> {
  const created = await app.inject({
    method: "POST",
    url: `/api/events/${w.event.id}/orders`,
    headers: { ...bearer(token), "idempotency-key": `buy-${Date.now()}-${++purchaseSeq}` },
    payload: { items: [{ ticket_type_id: w.tt.id, quantity }] },
  });
  if (created.statusCode !== 201) throw new Error(`order creation failed: ${created.statusCode} ${created.body}`);
  const order = created.json<{ order: { id: string; status: string; total_cents: number } }>().order;
  if (order.status === "paid") {
    const read = await app.inject({ method: "GET", url: `/api/orders/${order.id}`, headers: bearer(token) });
    return { id: order.id, ticketIds: read.json<{ tickets: { id: string }[] }>().tickets.map((t) => t.id), totalCents: order.total_cents };
  }
  const paid = await app.inject({ method: "POST", url: `/api/orders/${order.id}/pay`, headers: bearer(token), payload: { card_number: "4242424242424242" } });
  if (paid.statusCode !== 200) throw new Error(`payment failed: ${paid.statusCode} ${paid.body}`);
  return { id: order.id, ticketIds: paid.json<{ tickets: { id: string }[] }>().tickets.map((t) => t.id), totalCents: order.total_cents };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
