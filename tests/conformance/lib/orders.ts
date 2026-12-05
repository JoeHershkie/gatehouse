import assert from "node:assert/strict";
import { api, expectOk, listAll } from "./http.ts";
import type { Res } from "./http.ts";
import { ticketType } from "./fixtures.ts";
import type { LedgerEntry, Order, OrderBody, World } from "./fixtures.ts";

export const HOLD_SECONDS = Number(process.env.ORDER_HOLD_SECONDS ?? 600);
export const SHORT_HOLD_SKIP: string | false = HOLD_SECONDS < 60 ? `ORDER_HOLD_SECONDS is ${HOLD_SECONDS}s; this race needs pending orders to outlive it, so it runs against the default hold` : false;

export function postOrder(token: string, eventId: string, body: unknown, idem: string | null): Promise<Res<OrderBody>> {
  const headers: Record<string, string> = idem === null ? {} : { "idempotency-key": idem };
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, body, headers });
}

export function cancelReq(token: string, orderId: string): Promise<Res<{ order: Order }>> {
  return api<{ order: Order }>("POST", `/api/orders/${orderId}/cancel`, { token });
}

export async function getOrder(token: string, orderId: string): Promise<OrderBody> {
  return expectOk(await api<OrderBody>("GET", `/api/orders/${orderId}`, { token }));
}

export function myOrders(token: string): Promise<Order[]> {
  return listAll<Order>("/api/me/orders", token);
}

export function orgLedger(w: World): Promise<LedgerEntry[]> {
  return listAll<LedgerEntry>(`/api/orgs/${w.org.id}/ledger`, w.owner.token);
}

export async function entriesFor(w: World, orderId: string): Promise<LedgerEntry[]> {
  return (await orgLedger(w)).filter((e) => e.order_id === orderId);
}

export async function remaining(w: World, ttId = w.tt.id): Promise<number> {
  return (await ticketType(w.owner.token, w.org.id, w.event.id, ttId)).remaining;
}

export function no5xx(results: Res<unknown>[]): void {
  const bad = results.filter((r) => r.status >= 500);
  assert.equal(bad.length, 0, `server errors: ${bad.map((r) => `${r.req} -> ${r.status} ${r.text.slice(0, 200)}`).join("; ")}`);
}

export function codeBits(codes: string[]): number {
  const all = codes.join("");
  const shortest = (strip: RegExp) => Math.min(...codes.map((c) => c.replace(strip, "").length));
  if (/^[0-9a-fA-F-]+$/.test(all)) return shortest(/-/g) * 4;
  if (/^[0-9A-Z]+$/.test(all)) return shortest(/$^/) * Math.log2(36);
  if (/^[0-9a-zA-Z]+$/.test(all)) return shortest(/$^/) * Math.log2(62);
  if (/^[0-9a-zA-Z_=-]+$/.test(all) || /^[0-9a-zA-Z+/=]+$/.test(all)) return shortest(/=/g) * 6;
  return shortest(/$^/) * Math.log2(new Set(all).size);
}
