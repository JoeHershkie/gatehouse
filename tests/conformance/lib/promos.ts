import assert from "node:assert/strict";
import { api, expectOk, listAll } from "./http.ts";
import type { Res } from "./http.ts";
import { key, uid, world } from "./fixtures.ts";
import type { OrderBody, OrderItem, World, WorldOpts } from "./fixtures.ts";

export interface PromoCode {
  id: string;
  event_id: string;
  code: string;
  discount_type: string;
  discount_value: number;
  max_redemptions: number | null;
  ticket_type_ids: string[];
  starts_at: string | null;
  ends_at: string | null;
  active: boolean;
  redemptions: number;
  created_at: string;
}

export type PromoRes = Res<{ promo_code: PromoCode }>;

export const PROMO_FIELDS = ["id", "code", "discount_type", "discount_value", "max_redemptions", "ticket_type_ids", "starts_at", "ends_at", "active", "redemptions", "created_at"];

export const freshCode = (): string => `SAVE-${uid().toUpperCase()}`;

export function promoPath(orgId: string, eventId: string, promoId?: string): string {
  return `/api/orgs/${orgId}/events/${eventId}/promo-codes${promoId === undefined ? "" : `/${promoId}`}`;
}

export function promoBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { code: freshCode(), discount_type: "percent", discount_value: 10, ...overrides };
}

export function createPromoReq(token: string, orgId: string, eventId: string, body: unknown): Promise<PromoRes> {
  return api<{ promo_code: PromoCode }>("POST", promoPath(orgId, eventId), { token, body });
}

export async function createPromo(token: string, orgId: string, eventId: string, overrides: Record<string, unknown> = {}): Promise<PromoCode> {
  return expectOk(await createPromoReq(token, orgId, eventId, promoBody(overrides)), 201).promo_code;
}

export function patchPromoReq(token: string, orgId: string, eventId: string, promoId: string, body: unknown): Promise<PromoRes> {
  return api<{ promo_code: PromoCode }>("PATCH", promoPath(orgId, eventId, promoId), { token, body });
}

export function listPromos(token: string, orgId: string, eventId: string): Promise<PromoCode[]> {
  return listAll<PromoCode>(promoPath(orgId, eventId), token);
}

export async function readPromo(token: string, orgId: string, eventId: string, promoId: string): Promise<PromoCode> {
  const found = (await listPromos(token, orgId, eventId)).find((p) => p.id === promoId);
  assert.ok(found, `promo code ${promoId} is missing from the event's list`);
  return found;
}

export function promoOrderReq(token: string, eventId: string, items: OrderItem[], promo: unknown, idem: string = key()): Promise<Res<OrderBody>> {
  const body: Record<string, unknown> = { items };
  if (promo !== undefined) body.promo_code = promo;
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem, body });
}

export interface PromoWorld extends World {
  promo: PromoCode;
}

export async function promoWorld(promo: Record<string, unknown> = {}, opts: WorldOpts = {}): Promise<PromoWorld> {
  const w = await world({ tt: { price_cents: 2000, quantity: 100, ...(opts.tt ?? {}) }, ...(opts.event ? { event: opts.event } : {}), ...(opts.publish === undefined ? {} : { publish: opts.publish }) });
  return { ...w, promo: await createPromo(w.owner.token, w.org.id, w.event.id, promo) };
}

export function redemptions(w: PromoWorld): Promise<number> {
  return readPromo(w.owner.token, w.org.id, w.event.id, w.promo.id).then((p) => p.redemptions);
}
