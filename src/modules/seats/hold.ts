import { many, type Queryable } from "../../shared/db.ts";
import { ApiError } from "../../shared/errors.ts";

export const SEAT_LABEL = /^[A-Za-z0-9-]{1,10}$/;
export const MAX_SEATS_PER_TYPE = 5000;

export type TakenStatus = "held" | "sold";

/**
 * Inserts the seat rows of a new seated ticket type, in the order given, which is the seat map order.
 * The caller has validated the labels; a duplicate ignoring case fails on `seats_label_unique`.
 */
export async function createSeats(db: Queryable, ticketTypeId: string, labels: readonly string[]): Promise<void> {
  await db.query(
    `INSERT INTO seats (ticket_type_id, label)
     SELECT $1, x.label FROM unnest($2::text[]) WITH ORDINALITY AS x(label, n) ORDER BY x.n`,
    [ticketTypeId, labels],
  );
}

/** The requested labels that exist in the type, keyed by lower case, valued as created. Unknown labels are absent. */
export async function seatLabelsByType(db: Queryable, ticketTypeId: string, labels: readonly string[]): Promise<Map<string, string>> {
  const rows = await many<{ label: string }>(db, "SELECT label FROM seats WHERE ticket_type_id = $1 AND lower(label) = ANY($2::text[])", [
    ticketTypeId,
    labels.map((l) => l.toLowerCase()),
  ]);
  return new Map(rows.map((r) => [r.label.toLowerCase(), r.label]));
}

/**
 * Takes every requested seat for the order or none: locks the available ones in lower(label) order, then one
 * conditional UPDATE. Fewer seats than labels throws 409 seat_unavailable, and the caller's transaction rolls
 * back. Returns the labels as created, in the order requested. Call after locking the ticket type row.
 */
export async function holdSeats(
  db: Queryable,
  orderId: string,
  ticketTypeId: string,
  labels: readonly string[],
  status: TakenStatus,
): Promise<string[]> {
  const wanted = labels.map((l) => l.toLowerCase());
  const taken = await many<{ label: string }>(
    db,
    `WITH want AS (
       SELECT id FROM seats
        WHERE ticket_type_id = $1 AND lower(label) = ANY($2::text[]) AND status = 'available'
        ORDER BY lower(label) FOR NO KEY UPDATE
     )
     UPDATE seats s SET status = $3, order_id = $4 FROM want
      WHERE s.id = want.id AND s.status = 'available'
     RETURNING s.label`,
    [ticketTypeId, wanted, status, orderId],
  );
  if (taken.length !== new Set(wanted).size) throw new ApiError("seat_unavailable", "One or more of the requested seats is not available");
  const byLower = new Map(taken.map((t) => [t.label.toLowerCase(), t.label]));
  return wanted.map((l) => byLower.get(l) ?? l);
}

/**
 * Waitlist promotion: the first available seat of the type (creation order) for the promoted order, or null.
 * It waits for a locked seat rather than skipping it, so a seat being released in another transaction is never
 * passed over and a free unit always finds its seat. Call after locking the ticket type row.
 */
export async function holdNextSeat(db: Queryable, orderId: string, ticketTypeId: string, status: TakenStatus): Promise<string | null> {
  const rows = await many<{ label: string }>(
    db,
    `WITH next AS (
       SELECT id FROM seats WHERE ticket_type_id = $1 AND status = 'available' ORDER BY id LIMIT 1 FOR NO KEY UPDATE
     )
     UPDATE seats s SET status = $3, order_id = $2 FROM next WHERE s.id = next.id AND s.status = 'available' RETURNING s.label`,
    [ticketTypeId, orderId, status],
  );
  return rows[0]?.label ?? null;
}

/** Payment: the order's held seats become sold. */
export async function sellOrderSeats(db: Queryable, orderId: string): Promise<void> {
  await db.query("UPDATE seats SET status = 'sold' WHERE order_id = $1 AND status = 'held'", [orderId]);
}

/**
 * A pending order dies (cancel, expiry, event cancel): its held seats are available again. Seat locks are taken
 * in (ticket type, lower(label)) order, the order every seat writer uses.
 */
export async function releaseOrderSeats(db: Queryable, orderIds: readonly string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await db.query(
    `UPDATE seats SET status = 'available', order_id = NULL
      WHERE id IN (SELECT id FROM seats WHERE order_id = ANY($1::text[]) AND status = 'held'
                    ORDER BY ticket_type_id, lower(label) FOR NO KEY UPDATE)
        AND status = 'held'`,
    [orderIds],
  );
}

/**
 * Tickets voided by a refund or an event cancel: their sold seats are available again. A seat is freed only
 * while it still belongs to the ticket's order, so a repeated call never frees a seat someone has since bought.
 */
export async function releaseTicketSeats(db: Queryable, ticketIds: readonly string[]): Promise<void> {
  if (ticketIds.length === 0) return;
  await db.query(
    `UPDATE seats SET status = 'available', order_id = NULL
      WHERE id IN (SELECT s.id FROM seats s
                      JOIN tickets t ON t.ticket_type_id = s.ticket_type_id AND lower(t.seat) = lower(s.label) AND t.order_id = s.order_id
                    WHERE t.id = ANY($1::text[]) AND s.status = 'sold'
                    ORDER BY s.ticket_type_id, lower(s.label) FOR NO KEY UPDATE OF s)
        AND status = 'sold'`,
    [ticketIds],
  );
}
