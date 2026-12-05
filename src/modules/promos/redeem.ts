import { many, one, type Queryable } from "../../shared/db.ts";
import { ApiError } from "../../shared/errors.ts";
import type { Discount } from "../../shared/pricing.ts";
import type { DiscountType } from "../../shared/types.ts";
import { PROMO_CODE_PATTERN } from "./schemas.ts";

export interface UsablePromo {
  id: string;
  code: string;
  discount: Discount;
  /** Empty means every ticket type of the event. */
  ticket_type_ids: string[];
}

export const INVALID_PROMO_MESSAGE = "Promo code is not valid for this order";

const invalidPromo = (): ApiError => new ApiError("invalid_promo_code", INVALID_PROMO_MESSAGE);

export function promoCovers(promo: UsablePromo, ticketTypeId: string): boolean {
  return promo.ticket_type_ids.length === 0 || promo.ticket_type_ids.includes(ticketTypeId);
}

/** The stored form of a code a buyer typed, or null when it could never be one (so it matches nothing). */
export function normalizePromoCode(code: string): string | null {
  return PROMO_CODE_PATTERN.test(code) ? code.toUpperCase() : null;
}

interface PromoCheckRow {
  id: string;
  code: string;
  discount_type: DiscountType;
  discount_value: number;
  ticket_type_ids: string[];
  usable: boolean;
}

/**
 * Order creation, after the ticket type rows are locked: the event's code (any case), locked FOR NO KEY UPDATE.
 * Unknown, another event's, inactive, outside its window, or covering no ticket type of the order: 400
 * invalid_promo_code, always with the same message.
 */
export async function findUsablePromo(db: Queryable, eventId: string, code: string, ticketTypeIds: readonly string[]): Promise<UsablePromo> {
  const stored = normalizePromoCode(code);
  if (stored === null) throw invalidPromo();
  const row = await one<PromoCheckRow>(
    db,
    `SELECT id, code, discount_type, discount_value, ticket_type_ids,
            (active AND (starts_at IS NULL OR now() >= starts_at) AND (ends_at IS NULL OR now() < ends_at)) AS usable
       FROM promo_codes WHERE event_id = $1 AND code = $2 FOR NO KEY UPDATE`,
    [eventId, stored],
  );
  if (!row?.usable) throw invalidPromo();
  const promo: UsablePromo = {
    id: row.id,
    code: row.code,
    discount: { discount_type: row.discount_type, discount_value: row.discount_value },
    ticket_type_ids: row.ticket_type_ids,
  };
  if (!ticketTypeIds.some((id) => promoCovers(promo, id))) throw invalidPromo();
  return promo;
}

/**
 * After the order row is inserted, with the promo row still locked: one redemption per (code, user), then the
 * counter with one conditional UPDATE. 409 promo_code_already_used first, then promo_code_exhausted. Either
 * error leaves the transaction to be rolled back by the caller.
 */
export async function claimRedemption(db: Queryable, promo: UsablePromo, userId: string, orderId: string): Promise<void> {
  const claimed = await db.query(
    "INSERT INTO promo_redemptions (promo_code_id, user_id, order_id) VALUES ($1, $2, $3) ON CONFLICT (promo_code_id, user_id) DO NOTHING",
    [promo.id, userId, orderId],
  );
  if (claimed.rowCount !== 1) throw new ApiError("promo_code_already_used", "You have already used this promo code");
  const counted = await db.query(
    "UPDATE promo_codes SET redeemed = redeemed + 1 WHERE id = $1 AND (max_redemptions IS NULL OR redeemed < max_redemptions)",
    [promo.id],
  );
  if (counted.rowCount !== 1) throw new ApiError("promo_code_exhausted", "This promo code has reached its maximum redemptions");
}

/**
 * A pending order dies (cancel, expiry, event cancel): its redemption is released, once. Call it in the
 * transaction that changes the orders' status, after the ticket type locks. Promo rows lock in id order before
 * the rows are deleted, and each counter goes down by the rows this call actually deleted, so a second call for
 * the same orders changes nothing.
 */
export async function releaseRedemptions(db: Queryable, orderIds: readonly string[]): Promise<void> {
  if (orderIds.length === 0) return;
  const promos = await many<{ promo_code_id: string }>(
    db,
    "SELECT DISTINCT promo_code_id FROM promo_redemptions WHERE order_id = ANY($1::text[]) ORDER BY promo_code_id",
    [orderIds],
  );
  if (promos.length === 0) return;
  await db.query("SELECT id FROM promo_codes WHERE id = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE", [promos.map((p) => p.promo_code_id)]);
  await db.query(
    `WITH gone AS (DELETE FROM promo_redemptions WHERE order_id = ANY($1::text[]) RETURNING promo_code_id),
          n AS (SELECT promo_code_id, count(*)::int AS n FROM gone GROUP BY promo_code_id)
     UPDATE promo_codes p SET redeemed = p.redeemed - n.n FROM n WHERE p.id = n.promo_code_id`,
    [orderIds],
  );
}

/**
 * For order creation, before it locks ticket types: pending orders past expires_at that still hold a redemption
 * of this event's code. Reclaiming them with the order's own due holds (ticket types first, then the promo row)
 * frees a redemption the expiry sweeper has not released yet. Takes no locks.
 */
export async function dueRedemptionOrders(db: Queryable, eventId: string, code: string): Promise<string[]> {
  const stored = normalizePromoCode(code);
  if (stored === null) return [];
  const rows = await many<{ id: string }>(
    db,
    `SELECT o.id FROM promo_codes p
       JOIN promo_redemptions r ON r.promo_code_id = p.id
       JOIN orders o ON o.id = r.order_id
      WHERE p.event_id = $1 AND p.code = $2 AND o.status = 'pending' AND o.expires_at <= now()
      ORDER BY o.id`,
    [eventId, stored],
  );
  return rows.map((r) => r.id);
}
