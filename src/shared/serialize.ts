import { iso, isoRequired } from "./time.ts";
import type { EventStatus, LedgerType, OrderStatus, Role, TeamRole, TicketStatus, WebhookEventType } from "./types.ts";

// Row shapes as selected from the tables in db/migrations, and the one JSON shape each entity has in
// every response and webhook. All modules serialize through these functions.

export interface UserRow { id: string; email: string; name: string; created_at: Date }
export const serializeUser = (u: UserRow) => ({ id: u.id, email: u.email, name: u.name, created_at: isoRequired(u.created_at) });

export interface OrgRow { id: string; name: string; slug: string; created_at: Date }
export const serializeOrg = (o: OrgRow) => ({ id: o.id, name: o.name, slug: o.slug, created_at: isoRequired(o.created_at) });

export const serializeMember = (u: UserRow, role: Role) => ({ user: serializeUser(u), role });

export interface EventRow {
  id: string;
  org_id: string;
  title: string;
  description: string;
  timezone: string;
  starts_at_local: string;
  ends_at_local: string;
  starts_at: Date;
  ends_at: Date;
  status: EventStatus;
  cover_content_type: string | null;
  team_id: string | null;
  created_at: Date;
  updated_at: Date;
}
export const coverUrl = (eventId: string) => `/api/events/${encodeURIComponent(eventId)}/cover`;
export const serializeEvent = (e: EventRow) => ({
  id: e.id,
  org_id: e.org_id,
  title: e.title,
  description: e.description,
  timezone: e.timezone,
  starts_at_local: e.starts_at_local,
  ends_at_local: e.ends_at_local,
  starts_at: isoRequired(e.starts_at),
  ends_at: isoRequired(e.ends_at),
  status: e.status,
  cover_url: e.cover_content_type ? coverUrl(e.id) : null,
  team_id: e.team_id ?? null,
  created_at: isoRequired(e.created_at),
  updated_at: isoRequired(e.updated_at),
});

export interface TeamRow { id: string; org_id: string; name: string; parent_team_id: string | null; depth: number; created_at: Date }
export const serializeTeam = (t: TeamRow) => ({
  id: t.id,
  org_id: t.org_id,
  name: t.name,
  parent_team_id: t.parent_team_id,
  created_at: isoRequired(t.created_at),
});
export const serializeTeamMember = (u: UserRow, role: TeamRole) => ({ user: serializeUser(u), role });
export const serializeTeamMembership = (teamId: string, u: UserRow, role: TeamRole) => ({ team_id: teamId, user: serializeUser(u), role });

export interface TicketTypeRow {
  id: string;
  event_id: string;
  name: string;
  price_cents: number;
  quantity: number;
  max_per_order: number;
  sales_start: Date | null;
  sales_end: Date | null;
  reserved: number;
  issued: number;
  created_at: Date;
  updated_at: Date;
}
export const serializeTicketType = (t: TicketTypeRow) => ({
  id: t.id,
  event_id: t.event_id,
  name: t.name,
  price_cents: t.price_cents,
  quantity: t.quantity,
  max_per_order: t.max_per_order,
  sales_start: iso(t.sales_start),
  sales_end: iso(t.sales_end),
  remaining: t.quantity - t.reserved - t.issued,
  created_at: isoRequired(t.created_at),
  updated_at: isoRequired(t.updated_at),
});

export interface OrderItemRow { ticket_type_id: string; quantity: number; unit_price_cents: number }
export interface OrderRow {
  id: string;
  user_id: string;
  event_id: string;
  org_id: string;
  status: OrderStatus;
  total_cents: number;
  expires_at: Date | null;
  card_last4: string | null;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
}
/** status must already be the effective status (a pending order past expires_at reads as expired). */
export const serializeOrder = (o: OrderRow, items: OrderItemRow[]) => ({
  id: o.id,
  user_id: o.user_id,
  event_id: o.event_id,
  org_id: o.org_id,
  status: o.status,
  items: items.map((i) => ({ ticket_type_id: i.ticket_type_id, quantity: i.quantity, unit_price_cents: i.unit_price_cents })),
  total_cents: o.total_cents,
  expires_at: iso(o.expires_at),
  card_last4: o.card_last4,
  paid_at: iso(o.paid_at),
  created_at: isoRequired(o.created_at),
  updated_at: isoRequired(o.updated_at),
});

export interface TicketRow {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
  event_id: string;
  holder_email: string;
  holder_name: string;
  code: string;
  status: TicketStatus;
  price_cents: number;
  checked_in_at: Date | null;
  created_at: Date;
}
/** With the code: only for the buyer or the holder (order responses, GET /api/me/tickets) and check-in. */
export const serializeTicket = (t: TicketRow) => ({ ...serializeTicketNoCode(t), code: t.code });
/** Without the code: attendee lists, CSV, webhooks and any response to someone other than buyer or holder. */
export const serializeTicketNoCode = (t: TicketRow) => ({
  id: t.id,
  order_id: t.order_id,
  ticket_type_id: t.ticket_type_id,
  event_id: t.event_id,
  holder_email: t.holder_email,
  holder_name: t.holder_name,
  status: t.status,
  price_cents: t.price_cents,
  checked_in_at: iso(t.checked_in_at),
  created_at: isoRequired(t.created_at),
});

export interface RefundRow { id: string; order_id: string; amount_cents: number; created_at: Date }
export const serializeRefund = (r: RefundRow, ticketIds: string[]) => ({
  id: r.id,
  order_id: r.order_id,
  amount_cents: r.amount_cents,
  ticket_ids: ticketIds,
  created_at: isoRequired(r.created_at),
});

export interface LedgerRow { id: string; org_id: string; order_id: string; type: LedgerType; amount_cents: number; created_at: Date }
export const serializeLedgerEntry = (l: LedgerRow) => ({
  id: l.id,
  org_id: l.org_id,
  order_id: l.order_id,
  type: l.type,
  amount_cents: l.amount_cents,
  created_at: isoRequired(l.created_at),
});

export interface WebhookRow { id: string; org_id: string; url: string; event_types: WebhookEventType[]; lead_user_id?: string | null; created_at: Date }
/** Never includes the secret: it is returned once, beside this object, when the webhook is created. */
export const serializeWebhook = (w: WebhookRow) => ({
  id: w.id,
  org_id: w.org_id,
  url: w.url,
  events: w.event_types,
  created_at: isoRequired(w.created_at),
});

export interface WebhookAttemptRow { id: string; event_id: string; type: WebhookEventType; attempt: number; status_code: number | null; created_at: Date }
export const serializeWebhookAttempt = (a: WebhookAttemptRow) => ({
  id: a.id,
  event_id: a.event_id,
  type: a.type,
  attempt: a.attempt,
  status_code: a.status_code,
  created_at: isoRequired(a.created_at),
});
