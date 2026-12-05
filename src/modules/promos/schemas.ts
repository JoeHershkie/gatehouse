import { Type, type Static } from "typebox";
import { invalid } from "../../shared/errors.ts";

export const PROMO_CODE_PATTERN = /^[A-Za-z0-9-]{4,32}$/;
export const PERCENT_MAX = 100;
export const MAX_TICKET_TYPE_IDS = 1_000;
const INT4_MAX = 2_147_483_647;

const Code = Type.String({ pattern: PROMO_CODE_PATTERN.source, description: "4 to 32 letters, digits and hyphens; stored upper case" });
const DiscountTypeSchema = Type.Union([Type.Literal("percent"), Type.Literal("amount")]);
const DiscountValue = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "1 to 100 for percent; cents, at least 1, for amount" });
const MaxRedemptions = Type.Union([Type.Integer({ minimum: 1, maximum: INT4_MAX }), Type.Null()], { description: "null means unlimited" });
const TicketTypeIds = Type.Union([Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: MAX_TICKET_TYPE_IDS }), Type.Null()]);
const UtcTimestamp = Type.Union([Type.String({ minLength: 1, maxLength: 40, description: "ISO 8601 UTC timestamp" }), Type.Null()]);

export const CreatePromoBody = Type.Object({
  code: Code,
  discount_type: DiscountTypeSchema,
  discount_value: DiscountValue,
  max_redemptions: Type.Optional(MaxRedemptions),
  ticket_type_ids: Type.Optional(TicketTypeIds),
  starts_at: Type.Optional(UtcTimestamp),
  ends_at: Type.Optional(UtcTimestamp),
  active: Type.Optional(Type.Boolean()),
});
export type CreatePromoBody = Static<typeof CreatePromoBody>;

export const PatchPromoBody = Type.Object(
  {
    max_redemptions: Type.Optional(MaxRedemptions),
    ends_at: Type.Optional(UtcTimestamp),
    active: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type PatchPromoBody = Static<typeof PatchPromoBody>;

export function requirePercentRange(body: Pick<CreatePromoBody, "discount_type" | "discount_value">): void {
  if (body.discount_type === "percent" && body.discount_value > PERCENT_MAX) throw invalid("discount_value: must be 1 to 100 for percent");
}

export function requireWindow(startsAt: Date | null, endsAt: Date | null): void {
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) throw invalid("ends_at must be after starts_at");
}

export function uniqueIds(ids: readonly string[] | null | undefined): string[] {
  const list = [...new Set(ids ?? [])];
  if (list.some((id) => id.includes("\u0000"))) throw invalid("ticket_type_ids: not a ticket type of this event");
  return list;
}

const EDITABLE = Object.keys(PatchPromoBody.properties);

/** Before parse(PatchPromoBody): a plain 400 naming the first field that cannot change, or asking for one that can. */
export function editableOnly(body: unknown): void {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return;
  const keys = Object.keys(body);
  const fixed = keys.find((k) => !EDITABLE.includes(k));
  if (fixed !== undefined) throw invalid(`${fixed} cannot be changed: only ${EDITABLE.slice(0, -1).join(", ")} and ${EDITABLE.at(-1) ?? ""} can`);
  if (keys.length === 0) throw invalid(`Send at least one of ${EDITABLE.slice(0, -1).join(", ")} and ${EDITABLE.at(-1) ?? ""}`);
}
