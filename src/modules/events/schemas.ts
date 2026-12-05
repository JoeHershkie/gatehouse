import { Type, type Static } from "typebox";
import { invalid } from "../../shared/errors.ts";

const Title = Type.String({ minLength: 1, maxLength: 200, pattern: "\\S" });
const Description = Type.String({ maxLength: 10_000 });
const Timezone = Type.String({ minLength: 1, maxLength: 64 });
const LocalTime = Type.String({ minLength: 1, maxLength: 32, description: "Wall-clock time YYYY-MM-DDTHH:mm, no offset" });
const Name = Type.String({ minLength: 1, maxLength: 200, pattern: "\\S" });
const PriceCents = Type.Integer({ minimum: 0, maximum: 100_000_000 });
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
});
export type CreateEventBody = Static<typeof CreateEventBody>;

export const PatchEventBody = Type.Object({
  title: Type.Optional(Title),
  description: Type.Optional(Description),
  timezone: Type.Optional(Timezone),
  starts_at_local: Type.Optional(LocalTime),
  ends_at_local: Type.Optional(LocalTime),
  team_id: Type.Optional(TeamRef),
});
export type PatchEventBody = Static<typeof PatchEventBody>;

export const CreateTicketTypeBody = Type.Object({
  name: Name,
  price_cents: PriceCents,
  quantity: Quantity,
  max_per_order: Type.Optional(MaxPerOrder),
  sales_start: Type.Optional(UtcTimestamp),
  sales_end: Type.Optional(UtcTimestamp),
});
export type CreateTicketTypeBody = Static<typeof CreateTicketTypeBody>;

export const PatchTicketTypeBody = Type.Object({
  name: Type.Optional(Name),
  price_cents: Type.Optional(PriceCents),
  quantity: Type.Optional(Quantity),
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
