import assert from "node:assert/strict";
import { api, expectOk, listAll } from "./http.ts";
import type { Res } from "./http.ts";
import { key, payReq, publish, uid, world } from "./fixtures.ts";
import type { OrderBody, TicketType, World, WorldOpts } from "./fixtures.ts";

export interface Seat {
  label: string;
  status: string;
}

export interface SeatLine {
  ticket_type_id: string;
  seats?: unknown;
  quantity?: unknown;
}

export interface Seated extends World {
  seated: TicketType;
  labels: string[];
}

export function labels(n: number, prefix = "S"): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
}

export function seatedBody(seats: unknown, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: `Seated ${uid()}`, price_cents: 3000, seats, ...overrides };
}

export function seatedReq(token: string, orgId: string, eventId: string, body: Record<string, unknown>): Promise<Res<{ ticket_type: TicketType }>> {
  return api<{ ticket_type: TicketType }>("POST", `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body });
}

export async function createSeated(token: string, orgId: string, eventId: string, seats: string[], overrides: Record<string, unknown> = {}): Promise<TicketType> {
  return expectOk(await seatedReq(token, orgId, eventId, seatedBody(seats, overrides)), 201).ticket_type;
}

export async function seatedWorld(seats: string[] = labels(5), overrides: Record<string, unknown> = {}, opts: WorldOpts = {}): Promise<Seated> {
  const w = await world({ ...opts, publish: false });
  const seated = await createSeated(w.owner.token, w.org.id, w.event.id, seats, overrides);
  const event = opts.publish === false ? w.event : await publish(w.owner.token, w.org.id, w.event.id);
  return { ...w, event, seated, labels: seats };
}

export function seatMapPath(eventId: string, ttId: string): string {
  return `/api/events/${eventId}/ticket-types/${ttId}/seats`;
}

export function seatMapReq(eventId: string, ttId: string, token?: string, query = ""): Promise<Res<{ items: Seat[]; next_cursor: string | null }>> {
  return api<{ items: Seat[]; next_cursor: string | null }>("GET", `${seatMapPath(eventId, ttId)}${query}`, { token });
}

export function seatMap(eventId: string, ttId: string, token?: string): Promise<Seat[]> {
  return listAll<Seat>(seatMapPath(eventId, ttId), token);
}

export async function statuses(eventId: string, ttId: string): Promise<Record<string, string>> {
  return Object.fromEntries((await seatMap(eventId, ttId)).map((s) => [s.label, s.status]));
}

export async function assertStatuses(eventId: string, ttId: string, expected: Record<string, string>, what: string): Promise<void> {
  const got = await statuses(eventId, ttId);
  for (const [label, status] of Object.entries(expected)) assert.equal(got[label], status, `${what}: seat ${label} is ${String(got[label])}, expected ${status}`);
}

export function seatOrderReq(token: string, eventId: string, items: SeatLine[], idem: string | undefined = key()): Promise<Res<OrderBody>> {
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem, body: { items } });
}

export async function seatOrder(token: string, eventId: string, ttId: string, seats: string[]): Promise<OrderBody> {
  return expectOk(await seatOrderReq(token, eventId, [{ ticket_type_id: ttId, seats }]), 201);
}

export async function paidSeats(token: string, eventId: string, ttId: string, seats: string[]): Promise<OrderBody> {
  const o = await seatOrder(token, eventId, ttId, seats);
  if (o.order.status === "paid") return o;
  return expectOk(await payReq(token, o.order.id));
}

export async function seatedType(token: string, orgId: string, eventId: string, ttId: string): Promise<TicketType> {
  const body = expectOk(await api<{ ticket_types: TicketType[] }>("GET", `/api/orgs/${orgId}/events/${eventId}`, { token }));
  const tt = body.ticket_types.find((t) => t.id === ttId);
  assert.ok(tt, `ticket type ${ttId} missing from event ${eventId}`);
  return tt;
}
