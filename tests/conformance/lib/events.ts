import assert from "node:assert/strict";
import { api, expectIso, expectOk } from "./http.ts";
import type { Res } from "./http.ts";
import type { Event, EventBody, OrderBody, TicketType, Webhook } from "./fixtures.ts";

export const EVENT_FIELDS = [
  "id",
  "org_id",
  "title",
  "description",
  "timezone",
  "starts_at_local",
  "ends_at_local",
  "starts_at",
  "ends_at",
  "status",
  "cover_url",
  "created_at",
  "updated_at",
];

export const TICKET_TYPE_FIELDS = [
  "id",
  "event_id",
  "name",
  "price_cents",
  "quantity",
  "max_per_order",
  "sales_start",
  "sales_end",
  "remaining",
  "created_at",
  "updated_at",
];

export function assertFields(obj: unknown, fields: string[], what: string): void {
  assert.ok(obj && typeof obj === "object", `${what} must be an object, got ${JSON.stringify(obj)}`);
  for (const f of fields) assert.ok(f in obj, `${what} is missing field ${f}: ${JSON.stringify(obj)}`);
}

export function sameInstant(actual: unknown, expected: string, what: string): void {
  expectIso(actual, what);
  assert.equal(Date.parse(actual as string), Date.parse(expected), `${what}: expected ${expected}, got ${String(actual)}`);
}

export function eventPath(orgId: string, eventId: string, rest = ""): string {
  return `/api/orgs/${orgId}/events/${eventId}${rest}`;
}

export function postEvent(token: string, orgId: string, body: Record<string, unknown>): Promise<Res<{ event: Event }>> {
  return api<{ event: Event }>("POST", `/api/orgs/${orgId}/events`, { token, body });
}

export function patchEvent(token: string, orgId: string, eventId: string, body: Record<string, unknown>): Promise<Res<{ event: Event }>> {
  return api<{ event: Event }>("PATCH", eventPath(orgId, eventId), { token, body });
}

export function postTicketType(token: string, orgId: string, eventId: string, body: Record<string, unknown>): Promise<Res<{ ticket_type: TicketType }>> {
  return api<{ ticket_type: TicketType }>("POST", eventPath(orgId, eventId, "/ticket-types"), { token, body });
}

export function patchTicketType(
  token: string,
  orgId: string,
  eventId: string,
  ttId: string,
  body: Record<string, unknown>,
): Promise<Res<{ ticket_type: TicketType }>> {
  return api<{ ticket_type: TicketType }>("PATCH", eventPath(orgId, eventId, `/ticket-types/${ttId}`), { token, body });
}

export function cancelEvent(token: string, orgId: string, eventId: string): Promise<Res<{ event: Event }>> {
  return api<{ event: Event }>("POST", eventPath(orgId, eventId, "/cancel"), { token });
}

export function publishReq(token: string, orgId: string, eventId: string): Promise<Res<{ event: Event }>> {
  return api<{ event: Event }>("POST", eventPath(orgId, eventId, "/publish"), { token });
}

export async function memberEvent(token: string, orgId: string, eventId: string): Promise<EventBody> {
  return expectOk(await api<EventBody>("GET", eventPath(orgId, eventId), { token }));
}

export async function orderAs(token: string, orderId: string): Promise<OrderBody> {
  return expectOk(await api<OrderBody>("GET", `/api/orders/${orderId}`, { token }));
}

export async function addWebhook(token: string, orgId: string, url: string, events: string[]): Promise<{ webhook: Webhook; secret: string }> {
  return expectOk(await api<{ webhook: Webhook; secret: string }>("POST", `/api/orgs/${orgId}/webhooks`, { token, body: { url, events } }), 201);
}

export function utcLocal(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 16);
}
