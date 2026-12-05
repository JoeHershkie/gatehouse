import { api, expectOk, listAll } from "./http.ts";
import type { Res } from "./http.ts";
import { order, paidOrder, payReq, register, world } from "./fixtures.ts";
import type { Account, Order, OrderBody, Ticket, World, WorldOpts } from "./fixtures.ts";

export type Position = { position: number };

export function waitlistPath(eventId: string, ttId: string): string {
  return `/api/events/${eventId}/ticket-types/${ttId}/waitlist`;
}

export function join(token: string, eventId: string, ttId: string): Promise<Res<Position>> {
  return api<Position>("POST", waitlistPath(eventId, ttId), { token });
}

export function leave(token: string, eventId: string, ttId: string): Promise<Res<unknown>> {
  return api("DELETE", waitlistPath(eventId, ttId), { token });
}

export function myPosition(token: string, eventId: string, ttId: string): Promise<Res<Position>> {
  return api<Position>("GET", `${waitlistPath(eventId, ttId)}/me`, { token });
}

export async function getOrder(token: string, orderId: string): Promise<OrderBody> {
  return expectOk(await api<OrderBody>("GET", `/api/orders/${orderId}`, { token }));
}

export async function myOrders(token: string): Promise<Order[]> {
  return listAll<Order>("/api/me/orders", token);
}

export async function myTickets(token: string): Promise<Ticket[]> {
  return listAll<Ticket>("/api/me/tickets", token);
}

export function checkIn(token: string, orgId: string, eventId: string, code: string): Promise<Res<{ ticket: Ticket }>> {
  return api<{ ticket: Ticket }>("POST", `/api/orgs/${orgId}/events/${eventId}/check-in`, { token, body: { code } });
}

export function cancelOrder(token: string, orderId: string): Promise<Res<{ order: Order }>> {
  return api<{ order: Order }>("POST", `/api/orders/${orderId}/cancel`, { token });
}

export interface Bought extends World {
  paid: OrderBody;
}

export async function boughtWorld(qty: number, opts: WorldOpts = {}): Promise<Bought> {
  const w = await world(opts);
  const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: qty }]);
  return { ...w, paid };
}

export interface SoldOut extends World {
  holder: OrderBody;
  waiters: Account[];
}

export async function soldOutWorld(quantity: number, waiters: number, opts: { price?: number; pay?: boolean } = {}): Promise<SoldOut> {
  const w = await world({ tt: { quantity, price_cents: opts.price ?? 2500 } });
  const items = [{ ticket_type_id: w.tt.id, quantity }];
  const holder = opts.pay ? await paidOrder(w.buyer.token, w.event.id, items) : await order(w.buyer.token, w.event.id, items);
  const list: Account[] = [];
  for (let i = 0; i < waiters; i++) {
    const a = await register({ name: `Waiter ${i + 1}` });
    expectOk(await join(a.token, w.event.id, w.tt.id), 201);
    list.push(a);
  }
  return { ...w, holder, waiters: list };
}

export async function ordersFor(token: string, eventId: string): Promise<Order[]> {
  return (await myOrders(token)).filter((o) => o.event_id === eventId);
}

export { payReq };
