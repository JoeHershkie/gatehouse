import { Type, type Static } from "typebox";
import { invalid } from "../../shared/errors.ts";
import { MAX_SEATS_PER_TYPE } from "../seats/hold.ts";

const Title = Type.String({ minLength: 1, maxLength: 200, pattern: "\\S" });
const Description = Type.String({ maxLength: 10_000 });
const Timezone = Type.String({ minLength: 1, maxLength: 64 });
const LocalTime = Type.String({ minLength: 1, maxLength: 32, description: "Wall-clock time YYYY-MM-DDTHH:mm, no offset" });
const Name = Type.String({ minLength: 1, maxLength: 200, pattern: "\\S" });
const PriceCents = Type.Integer({ minimum: 0, maximum: 100_000_000 });
const FeeCents = Type.Integer({ minimum: 0, maximum: 100_000_000 });
const TaxRateBps = Type.Integer({ minimum: 0, maximum: 2_500, description: "Basis points: 1,300 is 13%" });
const SeatLabels = Type.Array(Type.String({ pattern: "^[A-Za-z0-9-]{1,10}$" }), {
  minItems: 1,
  maxItems: MAX_SEATS_PER_TYPE,
  description: "Seat labels, unique ignoring case, in seat map order",
});
const Quantity = Type.Integer({ minimum: 1, maximum: 1_000_000 });
const MaxPerOrder = Type.Integer({ minimum: 1, maximum: 1_000 });
const TeamRef = Type.Union([Type.String(), Type.Null()]);
const UtcTimestamp = Type.Union([Type.String({ minLength: 1, maxLength: 40, description: "ISO 8601 UTC timestamp" }), Type.Null()]);

export const CreateEventBody = Type.Object({
  title: Title,
  description: Type.Optional(Description),
  timezone: Timezone,
  starts_at_local: LocalTime,
  ends_at_local: LocalTime,
  team_id: Type.Optional(TeamRef),
  tax_rate_bps: Type.Optional(TaxRateBps),
});
export type CreateEventBody = Static<typeof CreateEventBody>;

export const PatchEventBody = Type.Object({
  title: Type.Optional(Title),
  description: Type.Optional(Description),
  timezone: Type.Optional(Timezone),
  starts_at_local: Type.Optional(LocalTime),
  ends_at_local: Type.Optional(LocalTime),
  team_id: Type.Optional(TeamRef),
  tax_rate_bps: Type.Optional(TaxRateBps),
});
export type PatchEventBody = Static<typeof PatchEventBody>;

export const CreateTicketTypeBody = Type.Object({
  name: Name,
  price_cents: PriceCents,
  fee_cents: Type.Optional(FeeCents),
  quantity: Type.Optional(Quantity),
  seats: Type.Optional(SeatLabels),
  max_per_order: Type.Optional(MaxPerOrder),
  sales_start: Type.Optional(UtcTimestamp),
  sales_end: Type.Optional(UtcTimestamp),
});
export type CreateTicketTypeBody = Static<typeof CreateTicketTypeBody>;

export const PatchTicketTypeBody = Type.Object({
  name: Type.Optional(Name),
  price_cents: Type.Optional(PriceCents),
  fee_cents: Type.Optional(FeeCents),
  quantity: Type.Optional(Quantity),
  seats: Type.Optional(Type.Unknown({ description: "Refused: seats cannot change after creation" })),
  max_per_order: Type.Optional(MaxPerOrder),
  sales_start: Type.Optional(UtcTimestamp),
  sales_end: Type.Optional(UtcTimestamp),
});
export type PatchTicketTypeBody = Static<typeof PatchTicketTypeBody>;

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?$/i;

export function parseUtcTimestamp(field: string, value: string | null | undefined): Date | null | undefined {
  if (value === undefined || value === null) return value;
  const m = TIMESTAMP.exec(value);
  if (!m) throw invalid(`${field}: must be an ISO 8601 UTC timestamp`);
  const [, y, mo, d, h, mi, s = "00", frac = "", zone = "Z"] = m;
  const millis = frac.padEnd(3, "0").slice(0, 3);
  const normal = `${y}-${mo}-${d}T${h}:${mi}:${s}.${millis}${zone.toUpperCase()}`;
  const ms = Date.parse(normal);
  const calendar = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
  const real =
    calendar.getUTCMonth() === Number(mo) - 1 && calendar.getUTCDate() === Number(d) && calendar.getUTCHours() === Number(h) &&
    calendar.getUTCMinutes() === Number(mi) && calendar.getUTCSeconds() === Number(s);
  if (Number.isNaN(ms) || !real) throw invalid(`${field}: must be an ISO 8601 UTC timestamp`);
  return new Date(ms);
}

export function requireSalesWindow(salesStart: Date | null, salesEnd: Date | null): void {
  if (salesStart && salesEnd && salesEnd.getTime() <= salesStart.getTime()) throw invalid("sales_end must be after sales_start");
}

export type Inventory = { seated: false; quantity: number } | { seated: true; quantity: number; seats: string[] };

export function inventoryOf(body: { quantity?: number | undefined; seats?: string[] | undefined }): Inventory {
  if (body.quantity !== undefined && body.seats !== undefined) throw invalid("Send either quantity or seats, not both");
  if (body.seats !== undefined) {
    const seen = new Set<string>();
    for (const label of body.seats) {
      const key = label.toLowerCase();
      if (seen.has(key)) throw invalid(`seats: duplicate label ${label} (labels are unique ignoring case)`);
      seen.add(key);
    }
    return { seated: true, quantity: body.seats.length, seats: body.seats };
  }
  if (body.quantity !== undefined) return { seated: false, quantity: body.quantity };
  throw invalid("Send quantity, or seats for a seated ticket type");
}

export function refuseSeatChange(seated: boolean, body: { quantity?: number | undefined; seats?: unknown }): void {
  if (body.seats !== undefined) throw invalid("seats cannot be changed after the ticket type is created");
  if (seated && body.quantity !== undefined) throw invalid("quantity of a seated ticket type is its number of seats and cannot be changed");
}
