import { loadConfig } from "../../shared/config.ts";
import { many, one, type Client, type Queryable } from "../../shared/db.ts";
import { newId } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import type { OrderRow, TicketTypeRow } from "../../shared/serialize.ts";
import { priceTicket } from "../../shared/pricing.ts";
import { releaseRedemptions } from "../promos/redeem.ts";
import { holdNextSeat, releaseOrderSeats } from "../seats/hold.ts";
import { issueTickets, orderJson } from "./store.ts";

let seamHoldSeconds: number | undefined;

function defaultHoldSeconds(): number {
  seamHoldSeconds ??= loadConfig().orderHoldSeconds;
  return seamHoldSeconds;
}

export async function lockTicketTypes(db: Queryable, ids: readonly string[]): Promise<Map<string, TicketTypeRow>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await many<TicketTypeRow>(
    db,
    "SELECT * FROM ticket_types WHERE id = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE",
    [unique],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

export async function releaseHolds(db: Queryable, orderIds: readonly string[], holdSeconds: number): Promise<void> {
  if (orderIds.length === 0) return;
  const lines = await many<{ ticket_type_id: string; units: number }>(
    db,
    `SELECT ticket_type_id, sum(quantity)::int AS units FROM order_items
      WHERE order_id = ANY($1::text[]) GROUP BY ticket_type_id ORDER BY ticket_type_id`,
    [orderIds],
  );
  await lockTicketTypes(db, lines.map((l) => l.ticket_type_id));
  await releaseRedemptions(db, orderIds);
  await releaseOrderSeats(db, orderIds);
  for (const line of lines) {
    await db.query("UPDATE ticket_types SET reserved = reserved - $2 WHERE id = $1", [line.ticket_type_id, line.units]);
    await offerToWaitlist(db, line.ticket_type_id, line.units, holdSeconds);
  }
}

/**
 * Seam owned by the orders lane, called by every path that frees inventory (order cancel, expiry,
 * refund). Contract: call it inside the transaction, while holding the ticket type row lock
 * (SELECT ... FOR NO KEY UPDATE), after you have already decremented `reserved` or `issued` for the
 * freed units. It offers each unit to the waitlist first: the first person in line gets a pending
 * order for 1 ticket (or a paid one if the price is 0), leaves the list, and waitlist.promoted fires.
 * Units nobody on the waitlist takes simply stay available.
 * Event cancellation does not call it: the event is closed and its waitlist cleared.
 */
export async function releaseUnits(client: Client, ticketTypeId: string, units: number): Promise<void> {
  await offerToWaitlist(client, ticketTypeId, units, defaultHoldSeconds());
}

interface PromotionTarget {
  ticket_type_id: string;
  event_id: string;
  org_id: string;
  price_cents: number;
  fee_cents: number;
  seated: boolean;
  tax_rate_bps: number;
  open: boolean;
}

interface Promoted {
  user_id: string;
  email: string;
  name: string;
}

export async function offerToWaitlist(db: Queryable, ticketTypeId: string, units: number, holdSeconds: number): Promise<void> {
  if (units <= 0) return;
  const target = await one<PromotionTarget>(
    db,
    `SELECT tt.id AS ticket_type_id, tt.event_id, e.org_id, tt.price_cents, tt.fee_cents, tt.seated, e.tax_rate_bps,
            (e.status = 'published' AND e.starts_at > now()) AS open
       FROM ticket_types tt JOIN events e ON e.id = tt.event_id WHERE tt.id = $1`,
    [ticketTypeId],
  );
  if (!target?.open) return;
  for (let i = 0; i < units; i++) {
    const next = await one<Promoted>(
      db,
      `WITH first AS (
         SELECT ticket_type_id, user_id FROM waitlist_entries WHERE ticket_type_id = $1 ORDER BY seq LIMIT 1 FOR UPDATE
       )
       DELETE FROM waitlist_entries w USING first, users u
        WHERE w.ticket_type_id = first.ticket_type_id AND w.user_id = first.user_id AND u.id = w.user_id
       RETURNING w.user_id, u.email, u.name`,
      [ticketTypeId],
    );
    if (!next) return;
    await promote(db, target, next, holdSeconds);
  }
}

async function promote(db: Queryable, t: PromotionTarget, user: Promoted, holdSeconds: number): Promise<void> {
  const unit = priceTicket(t, t.tax_rate_bps, null);
  const free = unit.total_cents === 0;
  const order = await one<OrderRow>(
    db,
    `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, expires_at, paid_at, source,
                         subtotal_cents, discount_cents, fees_cents, tax_cents)
     VALUES ($1, $2, $3, $4, $5, $6,
             CASE WHEN $7::boolean THEN NULL ELSE now() + make_interval(secs => $8::double precision) END,
             CASE WHEN $7::boolean THEN now() END, 'waitlist', $9, 0, $10, $11)
     RETURNING *`,
    [newId(), user.user_id, t.event_id, t.org_id, free ? "paid" : "pending", unit.total_cents, free, holdSeconds,
     unit.price_cents, unit.fee_cents, unit.tax_cents],
  );
  if (!order) throw new Error("waitlist promotion insert returned nothing");
  const seat = t.seated ? await holdNextSeat(db, order.id, t.ticket_type_id, free ? "sold" : "held") : null;
  const item = {
    ticket_type_id: t.ticket_type_id,
    quantity: 1,
    unit_price_cents: unit.price_cents,
    unit_discount_cents: 0,
    unit_fee_cents: unit.fee_cents,
    unit_tax_cents: unit.tax_cents,
    seats: seat === null ? null : [seat],
  };
  await db.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents, unit_fee_cents, unit_tax_cents, seats)
     VALUES ($1, $2, 1, $3, $4, $5, $6)`,
    [order.id, t.ticket_type_id, unit.price_cents, unit.fee_cents, unit.tax_cents, item.seats],
  );
  await db.query(
    free
      ? "UPDATE ticket_types SET issued = issued + 1 WHERE id = $1"
      : "UPDATE ticket_types SET reserved = reserved + 1 WHERE id = $1",
    [t.ticket_type_id],
  );
  const payload = { order: orderJson(order, [item]) };
  await enqueueWebhookEvent(db, t.org_id, "waitlist.promoted", payload, t.event_id);
  if (free) {
    await issueTickets(db, {
      orderId: order.id,
      eventId: t.event_id,
      orgId: t.org_id,
      holderEmail: user.email,
      holderName: user.name,
      item,
    });
    await enqueueWebhookEvent(db, t.org_id, "order.paid", payload, t.event_id);
  }
}
