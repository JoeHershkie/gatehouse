import assert from "node:assert/strict";
import { api, eventually, expectOk } from "./http.ts";
import type { Res } from "./http.ts";
import { key, payReq, uid, world } from "./fixtures.ts";
import type { Order, OrderBody, OrderItem, Summary, Ticket, World } from "./fixtures.ts";
import { myOrders } from "./money.ts";

export interface Totals {
  gross_cents: number;
  refunded_cents: number;
  net_cents: number;
}

export interface PromoCode {
  id: string;
  code: string;
  discount_type: string;
  discount_value: number;
  redemptions: number;
}

export interface Priced {
  price?: number;
  fee?: number;
  bps?: number;
  quantity?: number;
}

export function moneyTotals(s: Summary | Totals): Totals {
  return { gross_cents: s.gross_cents, refunded_cents: s.refunded_cents, net_cents: s.net_cents };
}

export function taxOf(base: number, bps: number): number {
  return Math.floor((base * bps + 5000) / 10000);
}

export function pricedWorld(p: Priced): Promise<World> {
  const event: Record<string, unknown> = {};
  const tt: Record<string, unknown> = { price_cents: p.price ?? 1000, quantity: p.quantity ?? 100 };
  if (p.bps !== undefined) event.tax_rate_bps = p.bps;
  if (p.fee !== undefined) tt.fee_cents = p.fee;
  return world({ event, tt });
}

export function promoReq(token: string, orgId: string, eventId: string, body: Record<string, unknown>): Promise<Res<{ promo_code: PromoCode }>> {
  return api<{ promo_code: PromoCode }>("POST", `/api/orgs/${orgId}/events/${eventId}/promo-codes`, { token, body });
}

export async function promo(w: World, body: Record<string, unknown>): Promise<PromoCode> {
  return expectOk(await promoReq(w.owner.token, w.org.id, w.event.id, { code: `P-${uid()}`, ...body }), 201).promo_code;
}

export function orderWith(token: string, eventId: string, items: OrderItem[], promoCode?: string): Promise<Res<OrderBody>> {
  const body: Record<string, unknown> = { items };
  if (promoCode !== undefined) body.promo_code = promoCode;
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem: key(), body });
}

export async function buy(token: string, eventId: string, items: OrderItem[], promoCode?: string): Promise<OrderBody> {
  const created = expectOk(await orderWith(token, eventId, items, promoCode), 201);
  if (created.order.status === "paid") return created;
  return expectOk(await payReq(token, created.order.id));
}

export function moneyOf(o: Order): { subtotal: number; discount: number; fees: number; tax: number; total: number } {
  for (const f of ["subtotal_cents", "discount_cents", "fees_cents", "tax_cents", "total_cents"] as const) {
    assert.ok(Number.isInteger(o[f]), `order ${o.id} must carry an integer ${f}: ${JSON.stringify(o)}`);
  }
  return { subtotal: o.subtotal_cents ?? NaN, discount: o.discount_cents ?? NaN, fees: o.fees_cents ?? NaN, tax: o.tax_cents ?? NaN, total: o.total_cents };
}

export function ticketMoney(t: Ticket): { paid: number; fee: number; tax: number; refunded: number } {
  for (const f of ["price_paid_cents", "fee_cents", "tax_cents", "refunded_cents"] as const) {
    assert.ok(Number.isInteger(t[f]), `ticket ${t.id} must carry an integer ${f}: ${JSON.stringify(t)}`);
  }
  return { paid: t.price_paid_cents ?? NaN, fee: t.fee_cents ?? NaN, tax: t.tax_cents ?? NaN, refunded: t.refunded_cents ?? NaN };
}

export function summaryMoney(s: Summary): { fees: number; tax: number } {
  assert.ok(Number.isInteger(s.fees_cents) && Number.isInteger(s.tax_cents), `summary must carry integer fees_cents and tax_cents: ${JSON.stringify(s)}`);
  return { fees: s.fees_cents ?? NaN, tax: s.tax_cents ?? NaN };
}

export async function promotedFor(token: string, eventId: string): Promise<Order> {
  return eventually(`a promoted order for event ${eventId}`, async () => (await myOrders(token)).find((o) => o.event_id === eventId));
}
