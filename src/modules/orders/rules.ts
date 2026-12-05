import { createHash } from "node:crypto";
import { ApiError, invalid } from "../../shared/errors.ts";
import type { OrderStatus } from "../../shared/types.ts";

const PRINTABLE_ASCII = /^[\x20-\x7e]{1,255}$/;

export function parseIdempotencyKey(header: string | string[] | undefined): string {
  if (typeof header !== "string" || !PRINTABLE_ASCII.test(header)) {
    throw invalid("Idempotency-Key header is required: 1 to 255 printable ASCII characters");
  }
  return header;
}

export interface Line {
  ticket_type_id: string;
  quantity: number;
}

export function mergeLines(lines: readonly Line[]): Line[] {
  const totals = new Map<string, number>();
  for (const l of lines) totals.set(l.ticket_type_id, (totals.get(l.ticket_type_id) ?? 0) + l.quantity);
  return [...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity }));
}

export function orderRequestHash(eventId: string, merged: readonly Line[]): string {
  const canonical = JSON.stringify([eventId, merged.map((l) => [l.ticket_type_id, l.quantity])]);
  return createHash("sha256").update(canonical).digest("hex");
}

export const APPROVED_CARD = "4242424242424242";
export const DECLINED_CARD = "4000000000000002";

export type CardOutcome = "approved" | "declined";

export interface Card {
  outcome: CardOutcome;
  last4: string;
}

export function classifyCard(cardNumber: unknown): Card {
  if (cardNumber === APPROVED_CARD) return { outcome: "approved", last4: APPROVED_CARD.slice(-4) };
  if (cardNumber === DECLINED_CARD) return { outcome: "declined", last4: DECLINED_CARD.slice(-4) };
  throw new ApiError("invalid_card", "Card number is not valid");
}

export function effectiveStatus(o: { status: OrderStatus; expires_at: Date | null }, nowMs: number): OrderStatus {
  if (o.status === "pending" && o.expires_at !== null && o.expires_at.getTime() <= nowMs) return "expired";
  return o.status;
}
