import type { DiscountType } from "./types.ts";

export interface Discount {
  discount_type: DiscountType;
  discount_value: number;
}

export interface TicketMoney {
  price_cents: number;
  discount_cents: number;
  price_paid_cents: number;
  fee_cents: number;
  tax_cents: number;
  total_cents: number;
}

export interface OrderMoney {
  subtotal_cents: number;
  discount_cents: number;
  fees_cents: number;
  tax_cents: number;
  total_cents: number;
}

export type RefundReason = "refund" | "event_cancelled";

const BPS_DENOMINATOR = 10_000;

export function discountCents(priceCents: number, discount: Discount | null): number {
  if (discount === null) return 0;
  if (discount.discount_type === "percent") return Math.floor((priceCents * discount.discount_value) / 100);
  return Math.min(discount.discount_value, priceCents);
}

export function taxCents(baseCents: number, taxRateBps: number): number {
  return Math.floor((baseCents * taxRateBps + BPS_DENOMINATOR / 2) / BPS_DENOMINATOR);
}

/** `discount` is null for a ticket type the order's promo code does not cover. */
export function priceTicket(type: { price_cents: number; fee_cents: number }, taxRateBps: number, discount: Discount | null): TicketMoney {
  const discountPart = discountCents(type.price_cents, discount);
  const pricePaid = type.price_cents - discountPart;
  const tax = taxCents(pricePaid + type.fee_cents, taxRateBps);
  return {
    price_cents: type.price_cents,
    discount_cents: discountPart,
    price_paid_cents: pricePaid,
    fee_cents: type.fee_cents,
    tax_cents: tax,
    total_cents: pricePaid + type.fee_cents + tax,
  };
}

export function sumOrderMoney(lines: readonly { unit: TicketMoney; quantity: number }[]): OrderMoney {
  const sum = { subtotal_cents: 0, discount_cents: 0, fees_cents: 0, tax_cents: 0, total_cents: 0 };
  for (const { unit, quantity } of lines) {
    sum.subtotal_cents += unit.price_cents * quantity;
    sum.discount_cents += unit.discount_cents * quantity;
    sum.fees_cents += unit.fee_cents * quantity;
    sum.tax_cents += unit.tax_cents * quantity;
    sum.total_cents += unit.total_cents * quantity;
  }
  return sum;
}

export function refundCents(ticket: { price_paid_cents: number; fee_cents: number; tax_cents: number }, reason: RefundReason): number {
  const base = ticket.price_paid_cents + ticket.tax_cents;
  return reason === "event_cancelled" ? base + ticket.fee_cents : base;
}
