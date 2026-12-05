import { many, one, type Queryable } from "../../shared/db.ts";
import { ApiError } from "../../shared/errors.ts";
import type { Discount } from "../../shared/pricing.ts";
import type { DiscountType } from "../../shared/types.ts";

export interface UsablePromo {
  id: string;
  code: string;
  discount: Discount;
  /** Empty means every ticket type of the event. */
  ticket_type_ids: string[];
}

const INVALID_MESSAGE = "Promo code is not valid for this order";

export function promoCovers(promo: UsablePromo, ticketTypeId: string): boolean {
  return promo.ticket_type_ids.length === 0 || promo.ticket_type_ids.includes(ticketTypeId);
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
  const row = await one<PromoCheckRow>(
    db,
    `SELECT id, code, discount_type, discount_value, ticket_type_ids,
            (active AND (starts_at IS NULL OR now() >= starts_at) AND (ends_at IS NULL OR now() < ends_at)) AS usable
       FROM promo_codes WHERE event_id = $1 AND code = upper($2) FOR NO KEY UPDATE`,
    [eventId, code],
  );
  if (!row?.usable) throw new ApiError("invalid_promo_code", INVALID_MESSAGE);
  const promo: UsablePromo = {
    id: row.id,
    code: row.code,
    discount: { discount_type: row.discount_type, discount_value: row.discount_value },
    ticket_type_ids: row.ticket_type_ids,
  };
  if (!ticketTypeIds.some((id) => promoCovers(promo, id))) throw new ApiError("invalid_promo_code", INVALID_MESSAGE);
  return promo;
}

/**
 * After the order row is inserted, with the promo row still locked: one redemption per (code, user), then the
 * counter with one conditional UPDATE. 409 promo_code_already_used first, then promo_code_exhausted.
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

/** A pending order dies (cancel, expiry, event cancel): its redemption is released. Promo rows lock in id order. */
export async function releaseRedemptions(db: Queryable, orderIds: readonly string[]): Promise<void> {
  if (orderIds.length === 0) return;
  const gone = await many<{ promo_code_id: string; n: number }>(
    db,
    `SELECT promo_code_id, count(*)::int AS n FROM promo_redemptions WHERE order_id = ANY($1::text[])
      GROUP BY promo_code_id ORDER BY promo_code_id`,
    [orderIds],
  );
  if (gone.length === 0) return;
  await db.query("SELECT id FROM promo_codes WHERE id = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE", [gone.map((g) => g.promo_code_id)]);
  await db.query("DELETE FROM promo_redemptions WHERE order_id = ANY($1::text[])", [orderIds]);
  for (const g of gone) await db.query("UPDATE promo_codes SET redeemed = redeemed - $2 WHERE id = $1", [g.promo_code_id, g.n]);
}
