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

export interface RequestLine {
  ticket_type_id: string;
  quantity?: number | undefined;
  seats?: string[] | undefined;
}

export interface Line {
  ticket_type_id: string;
  quantity: number;
  seats: string[] | null;
}

function lineSeats(l: RequestLine): string[] | null {
  if ((l.quantity === undefined) === (l.seats === undefined)) {
    throw invalid("Each item needs exactly one of quantity or seats");
  }
  return l.seats ?? null;
}

export function mergeLines(lines: readonly RequestLine[]): Line[] {
  const merged = new Map<string, Line>();
  for (const l of lines) {
    const seats = lineSeats(l);
    const prior = merged.get(l.ticket_type_id);
    if (!prior) {
      merged.set(l.ticket_type_id, { ticket_type_id: l.ticket_type_id, quantity: seats ? seats.length : (l.quantity ?? 0), seats: seats && [...seats] });
      continue;
    }
    if ((prior.seats === null) !== (seats === null)) throw invalid("Items of one ticket type must all use quantity or all use seats");
    if (prior.seats && seats) {
      prior.seats.push(...seats);
      prior.quantity = prior.seats.length;
    } else {
      prior.quantity += l.quantity ?? 0;
    }
  }
  for (const l of merged.values()) {
    if (l.seats && new Set(l.seats.map((s) => s.toLowerCase())).size !== l.seats.length) {
      throw invalid("The same seat appears more than once in the order");
    }
  }
  return [...merged.values()].sort((a, b) => (a.ticket_type_id < b.ticket_type_id ? -1 : a.ticket_type_id > b.ticket_type_id ? 1 : 0));
}

export const PROMO_CODE_SHAPE = /^[A-Za-z0-9-]{4,32}$/;

export function orderRequestHash(eventId: string, merged: readonly Line[], promoCode: string | null): string {
  const lines = merged.map((l) => (l.seats ? [l.ticket_type_id, l.seats.map((s) => s.toLowerCase()).sort()] : [l.ticket_type_id, l.quantity]));
  const canonical = JSON.stringify([eventId, lines, promoCode === null ? null : promoCode.toUpperCase()]);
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
