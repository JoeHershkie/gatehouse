import { createHash } from "node:crypto";
import { ApiError, invalid } from "../../shared/errors.ts";
import type { OrderStatus, TicketStatus } from "../../shared/types.ts";

/** Statuses a refund request is evaluated against ticket by ticket. A `refunded` order has only void
 * tickets, so a request naming them gets 409 already_refunded rather than invalid_order_state. */
const TICKET_CHECKED_STATUSES: ReadonlySet<OrderStatus> = new Set(["paid", "partially_refunded", "refunded"]);

export interface RefundCandidate {
  id: string;
  ticket_type_id: string;
  status: TicketStatus;
  price_cents: number;
}

export interface RefundPlan {
  ticketIds: string[];
  amountCents: number;
  unitsByType: [ticketTypeId: string, units: number][];
}

const KEY_PATTERN = /^[\x20-\x7e]{1,255}$/;

/** The Idempotency-Key header: 1 to 255 printable ASCII characters, sent once. Anything else is 400. */
export function idempotencyKey(header: string | string[] | undefined): string {
  if (typeof header !== "string" || !KEY_PATTERN.test(header)) {
    throw invalid("Idempotency-Key header must be 1 to 255 printable ASCII characters");
  }
  return header;
}

/** Requested ticket ids without repeats, in the order the caller sent them. */
export function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** Two refund requests are the same body when they name the same order and the same set of tickets. */
export function refundRequestHash(orderId: string, ticketIds: readonly string[]): string {
  const canonical = JSON.stringify([orderId, uniqueIds(ticketIds).sort()]);
  return createHash("sha256").update(canonical).digest("hex");
}

/** 409 invalid_order_state for an order that never had refundable tickets (pending, cancelled, expired). */
export function assertOrderRefundable(status: OrderStatus): void {
  if (!TICKET_CHECKED_STATUSES.has(status)) throw new ApiError("invalid_order_state", `An order that is ${status} cannot be refunded`);
}

/** 400 when the list is empty or names a ticket that is not in this order. `found` holds the order's
 * tickets among those requested. Returns them in request order. */
export function selectTickets<T extends { id: string }>(requested: readonly string[], found: readonly T[]): T[] {
  if (requested.length === 0) throw invalid("ticket_ids must name at least one ticket");
  const byId = new Map(found.map((t) => [t.id, t]));
  return requested.map((id) => {
    const ticket = byId.get(id);
    if (!ticket) throw invalid(`Ticket ${id} does not belong to this order`);
    return ticket;
  });
}

/** 409 for the first ticket, in request order, that cannot be refunded; otherwise what to refund. */
export function planRefund(tickets: readonly RefundCandidate[]): RefundPlan {
  for (const t of tickets) {
    if (t.status === "void") throw new ApiError("already_refunded", `Ticket ${t.id} is already void`);
    if (t.status === "checked_in") throw new ApiError("ticket_checked_in", `Ticket ${t.id} is checked in`);
  }
  return {
    ticketIds: tickets.map((t) => t.id),
    amountCents: tickets.reduce((sum, t) => sum + t.price_cents, 0),
    unitsByType: countByType(tickets),
  };
}

/** Units per ticket type, sorted by ticket type id: the order ticket type rows are locked in. */
export function countByType(tickets: readonly { ticket_type_id: string }[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const t of tickets) counts.set(t.ticket_type_id, (counts.get(t.ticket_type_id) ?? 0) + 1);
  return [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface LedgerSummary {
  gross_cents: number;
  refunded_cents: number;
  net_cents: number;
}

export function ledgerSummary(grossCents: number, refundedCents: number): LedgerSummary {
  return { gross_cents: grossCents, refunded_cents: refundedCents, net_cents: grossCents - refundedCents };
}
