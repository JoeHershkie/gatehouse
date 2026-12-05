import { visibleEventsSql, type OrgAccess } from "../../shared/access.ts";
import { many, one, type Queryable } from "../../shared/db.ts";
import { newId } from "../../shared/ids.ts";
import type { EventRow, TicketTypeRow } from "../../shared/serialize.ts";
import type { ResolvedTimes } from "./localtime.ts";

export type EventRowSeq = EventRow & { seq: number };
export type LockMode = "FOR SHARE" | "FOR NO KEY UPDATE";

const EVENT_COLUMNS = `id, seq, org_id, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, status,
  cover_content_type, team_id, tax_rate_bps, created_at, updated_at`;
const TICKET_TYPE_COLUMNS = `id, event_id, name, price_cents, fee_cents, seated, quantity, max_per_order, sales_start, sales_end, reserved, issued,
  created_at, updated_at`;

export function findOrgEvent(db: Queryable, orgId: string, eventId: string, lock?: LockMode): Promise<EventRowSeq | undefined> {
  return one<EventRowSeq>(db, `SELECT ${EVENT_COLUMNS} FROM events WHERE id = $1 AND org_id = $2 ${lock ?? ""}`, [eventId, orgId]);
}

export function findPublishedEvent(db: Queryable, eventId: string): Promise<EventRowSeq | undefined> {
  return one<EventRowSeq>(db, `SELECT ${EVENT_COLUMNS} FROM events WHERE id = $1 AND status = 'published'`, [eventId]);
}

export interface EventFields {
  title: string;
  description: string;
  teamId: string | null;
  taxRateBps: number;
  times: ResolvedTimes;
}

export function insertEvent(db: Queryable, orgId: string, f: EventFields): Promise<EventRowSeq | undefined> {
  const t = f.times;
  return one<EventRowSeq>(
    db,
    `INSERT INTO events (id, org_id, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, team_id, tax_rate_bps)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${EVENT_COLUMNS}`,
    [newId(), orgId, f.title, f.description, t.timezone, t.startsAtLocal, t.endsAtLocal, t.startsAt, t.endsAt, f.teamId, f.taxRateBps],
  );
}

export function updateEvent(db: Queryable, eventId: string, f: EventFields): Promise<EventRowSeq | undefined> {
  const t = f.times;
  return one<EventRowSeq>(
    db,
    `UPDATE events SET title = $2, description = $3, timezone = $4, starts_at_local = $5, ends_at_local = $6, starts_at = $7,
       ends_at = $8, team_id = $9, tax_rate_bps = $10, updated_at = now()
     WHERE id = $1 RETURNING ${EVENT_COLUMNS}`,
    [eventId, f.title, f.description, t.timezone, t.startsAtLocal, t.endsAtLocal, t.startsAt, t.endsAt, f.teamId, f.taxRateBps],
  );
}

export function publishEvent(db: Queryable, eventId: string): Promise<EventRowSeq | undefined> {
  return one<EventRowSeq>(
    db,
    `UPDATE events SET status = 'published', updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING ${EVENT_COLUMNS}`,
    [eventId],
  );
}

export async function hasTicketTypes(db: Queryable, eventId: string): Promise<boolean> {
  const row = await one<{ found: boolean }>(db, "SELECT EXISTS (SELECT 1 FROM ticket_types WHERE event_id = $1) AS found", [eventId]);
  return row?.found ?? false;
}

export function listOrgEvents(db: Queryable, a: OrgAccess, afterSeq: number, limit: number): Promise<EventRowSeq[]> {
  const params: unknown[] = [a.orgId, afterSeq, limit];
  return many<EventRowSeq>(
    db,
    `SELECT ${EVENT_COLUMNS} FROM events WHERE org_id = $1 AND seq > $2 AND ${visibleEventsSql(a, "team_id", params)} ORDER BY seq LIMIT $3`,
    params,
  );
}

export function listPublishedEvents(db: Queryable, orgSlug: string | null, afterSeq: number, limit: number): Promise<EventRowSeq[]> {
  if (orgSlug === null) {
    return many<EventRowSeq>(
      db,
      `SELECT ${EVENT_COLUMNS} FROM events WHERE status = 'published' AND seq > $1 ORDER BY seq LIMIT $2`,
      [afterSeq, limit],
    );
  }
  return many<EventRowSeq>(
    db,
    `SELECT ${EVENT_COLUMNS} FROM events
      WHERE org_id = (SELECT id FROM orgs WHERE slug = $1) AND status = 'published' AND seq > $2 ORDER BY seq LIMIT $3`,
    [orgSlug, afterSeq, limit],
  );
}

export function listTicketTypes(db: Queryable, eventId: string): Promise<TicketTypeRow[]> {
  return many<TicketTypeRow>(db, `SELECT ${TICKET_TYPE_COLUMNS} FROM ticket_types WHERE event_id = $1 ORDER BY seq`, [eventId]);
}

export function findEventTicketType(db: Queryable, eventId: string, ticketTypeId: string, lock?: LockMode): Promise<TicketTypeRow | undefined> {
  return one<TicketTypeRow>(
    db,
    `SELECT ${TICKET_TYPE_COLUMNS} FROM ticket_types WHERE id = $1 AND event_id = $2 ${lock ?? ""}`,
    [ticketTypeId, eventId],
  );
}

export interface TicketTypeFields {
  name: string;
  priceCents: number;
  feeCents: number;
  quantity: number;
  maxPerOrder: number;
  salesStart: Date | null;
  salesEnd: Date | null;
}

export function insertTicketType(
  db: Queryable,
  eventId: string,
  f: TicketTypeFields & { seated: boolean },
): Promise<TicketTypeRow | undefined> {
  return one<TicketTypeRow>(
    db,
    `INSERT INTO ticket_types (id, event_id, name, price_cents, fee_cents, seated, quantity, max_per_order, sales_start, sales_end)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${TICKET_TYPE_COLUMNS}`,
    [newId(), eventId, f.name, f.priceCents, f.feeCents, f.seated, f.quantity, f.maxPerOrder, f.salesStart, f.salesEnd],
  );
}

export function updateTicketType(db: Queryable, ticketTypeId: string, f: TicketTypeFields): Promise<TicketTypeRow | undefined> {
  return one<TicketTypeRow>(
    db,
    `UPDATE ticket_types SET name = $2, price_cents = $3, fee_cents = $4, quantity = $5, max_per_order = $6, sales_start = $7,
       sales_end = $8, updated_at = now()
     WHERE id = $1 RETURNING ${TICKET_TYPE_COLUMNS}`,
    [ticketTypeId, f.name, f.priceCents, f.feeCents, f.quantity, f.maxPerOrder, f.salesStart, f.salesEnd],
  );
}
