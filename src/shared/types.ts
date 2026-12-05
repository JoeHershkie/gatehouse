export const ROLES = ["owner", "staff"] as const;
export type Role = (typeof ROLES)[number];

export const TEAM_ROLES = ["lead", "member"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
export const TEAM_MAX_DEPTH = 5;

export const EVENT_STATUSES = ["draft", "published", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const ORDER_STATUSES = ["pending", "paid", "cancelled", "expired", "partially_refunded", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const TICKET_STATUSES = ["valid", "void", "checked_in"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const LEDGER_TYPES = ["payment", "refund"] as const;
export type LedgerType = (typeof LEDGER_TYPES)[number];

export const WEBHOOK_EVENT_TYPES = ["order.paid", "order.refunded", "ticket.checked_in", "waitlist.promoted", "event.cancelled"] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}
