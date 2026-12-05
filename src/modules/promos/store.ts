import { many, one, type Queryable } from "../../shared/db.ts";
import { newId } from "../../shared/ids.ts";
import type { PromoCodeRow } from "../../shared/serialize.ts";
import type { DiscountType } from "../../shared/types.ts";

export type PromoRowSeq = PromoCodeRow & { seq: number };

export interface NewPromo {
  code: string;
  discountType: DiscountType;
  discountValue: number;
  maxRedemptions: number | null;
  ticketTypeIds: string[];
  startsAt: Date | null;
  endsAt: Date | null;
  active: boolean;
}

export interface PromoEdit {
  maxRedemptions: number | null;
  endsAt: Date | null;
  active: boolean;
}

export async function findPromo(db: Queryable, eventId: string, promoId: string, lock = ""): Promise<PromoRowSeq | undefined> {
  return one<PromoRowSeq>(db, `SELECT * FROM promo_codes WHERE id = $1 AND event_id = $2 ${lock}`, [promoId, eventId]);
}

export async function listPromos(db: Queryable, eventId: string, afterSeq: number, limit: number): Promise<PromoRowSeq[]> {
  return many<PromoRowSeq>(db, "SELECT * FROM promo_codes WHERE event_id = $1 AND seq > $2 ORDER BY seq LIMIT $3", [eventId, afterSeq, limit]);
}

/** The ids, of those given, that are ticket types of the event. */
export async function eventTicketTypeIds(db: Queryable, eventId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await many<{ id: string }>(db, "SELECT id FROM ticket_types WHERE event_id = $1 AND id = ANY($2::text[])", [eventId, ids]);
  return new Set(rows.map((r) => r.id));
}

export async function insertPromo(db: Queryable, eventId: string, orgId: string, p: NewPromo): Promise<PromoRowSeq | undefined> {
  return one<PromoRowSeq>(
    db,
    `INSERT INTO promo_codes (id, event_id, org_id, code, discount_type, discount_value, max_redemptions, ticket_type_ids, starts_at, ends_at, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11) RETURNING *`,
    [newId(), eventId, orgId, p.code, p.discountType, p.discountValue, p.maxRedemptions, p.ticketTypeIds, p.startsAt, p.endsAt, p.active],
  );
}

export async function updatePromo(db: Queryable, promoId: string, e: PromoEdit): Promise<PromoRowSeq | undefined> {
  return one<PromoRowSeq>(
    db,
    "UPDATE promo_codes SET max_redemptions = $2, ends_at = $3, active = $4, updated_at = now() WHERE id = $1 RETURNING *",
    [promoId, e.maxRedemptions, e.endsAt, e.active],
  );
}
