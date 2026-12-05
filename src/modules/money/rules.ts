import { createHash } from "node:crypto";
import { ApiError, invalid } from "../../shared/errors.ts";
import { refundCents } from "../../shared/pricing.ts";
import type { LedgerSummary } from "../../shared/serialize.ts";
import type { OrderStatus, TicketStatus } from "../../shared/types.ts";

/** C-378: only these orders can be refunded; every other status, `refunded` included, is 409
 * invalid_order_state whatever the body names (ADR 0252). */
const REFUNDABLE_STATUSES: ReadonlySet<OrderStatus> = new Set(["paid", "partially_refunded"]);

export interface RefundCandidate {
  id: string;
  ticket_type_id: string;
  status: TicketStatus;
  price_paid_cents: number;
  fee_cents: number;
  tax_cents: number;
}

export interface RefundPlan {
  ticketIds: string[];
  refundedCents: number[];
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

/** 409 invalid_order_state for an order that is not paid or partially refunded. */
export function assertOrderRefundable(status: OrderStatus): void {
  if (!REFUNDABLE_STATUSES.has(status)) throw new ApiError("invalid_order_state", `An order that is ${status} cannot be refunded`);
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
  const refundedCents = tickets.map((t) => refundCents(t, "refund"));
  return {
    ticketIds: tickets.map((t) => t.id),
    refundedCents,
    amountCents: refundedCents.reduce((sum, c) => sum + c, 0),
    unitsByType: countByType(tickets),
  };
}

/** Units per ticket type, sorted by ticket type id: the order ticket type rows are locked in. */
export function countByType(tickets: readonly { ticket_type_id: string }[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const t of tickets) counts.set(t.ticket_type_id, (counts.get(t.ticket_type_id) ?? 0) + 1);
  return [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface LedgerTotals {
  gross: number;
  refunded: number;
  fees: number;
  tax: number;
}

/** C-778: fees and tax are what was charged on ever-paid orders and not paid back, over the same entries. */
export function ledgerSummary(t: LedgerTotals): LedgerSummary {
  return { gross_cents: t.gross, refunded_cents: t.refunded, net_cents: t.gross - t.refunded, fees_cents: t.fees, tax_cents: t.tax };
}
