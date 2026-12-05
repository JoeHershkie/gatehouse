import { randomUUID } from "node:crypto";
import { api, expectOk } from "./http.ts";
import type { Res } from "./http.ts";

export interface User {
  id: string;
  email: string;
  name: string;
  created_at: string;
}
export interface Org {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  role?: string;
}
export interface Member {
  user: User;
  role: string;
}
export interface Event {
  id: string;
  org_id: string;
  title: string;
  description: string;
  timezone: string;
  starts_at_local: string;
  ends_at_local: string;
  starts_at: string;
  ends_at: string;
  status: string;
  cover_url: string | null;
  created_at: string;
  updated_at: string;
  tax_rate_bps?: number;
}
export interface TicketType {
  id: string;
  event_id: string;
  name: string;
  price_cents: number;
  quantity: number;
  max_per_order: number;
  sales_start: string | null;
  sales_end: string | null;
  remaining: number;
  created_at: string;
  updated_at: string;
  fee_cents?: number;
  seated?: boolean;
}
export interface OrderItem {
  ticket_type_id: string;
  quantity: number;
  unit_price_cents?: number;
  seats?: string[] | null;
}
export interface Order {
  id: string;
  user_id: string;
  event_id: string;
  org_id: string;
  status: string;
  items: OrderItem[];
  total_cents: number;
  expires_at: string | null;
  card_last4: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
  subtotal_cents?: number;
  discount_cents?: number;
  fees_cents?: number;
  tax_cents?: number;
  promo_code?: string | null;
}
export interface Ticket {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
  event_id: string;
  holder_email: string;
  holder_name: string;
  status: string;
  price_cents: number;
  checked_in_at: string | null;
  created_at: string;
  code?: string;
  seat?: string | null;
  price_paid_cents?: number;
  fee_cents?: number;
  tax_cents?: number;
  refunded_cents?: number;
  transfer_count?: number;
}
export interface Refund {
  id: string;
  order_id: string;
  amount_cents: number;
  ticket_ids: string[];
  created_at: string;
}
export interface LedgerEntry {
  id: string;
  org_id: string;
  order_id: string;
  type: string;
  amount_cents: number;
  created_at: string;
}
export interface Summary {
  gross_cents: number;
  refunded_cents: number;
  net_cents: number;
  fees_cents?: number;
  tax_cents?: number;
}
export interface Webhook {
  id: string;
  org_id: string;
  url: string;
  events: string[];
  created_at: string;
  secret?: string;
}
export interface Delivery {
  id: string;
  event_id: string;
  type: string;
  attempt: number;
  status_code: number | null;
  created_at: string;
}

export type OrderBody = { order: Order; tickets: Ticket[] };
export type EventBody = { event: Event; ticket_types: TicketType[] };

export const CARD_OK = "4242424242424242";
export const CARD_DECLINED = "4000000000000002";
export const PASSWORD = "correct-horse-battery";

export const uid = (): string => randomUUID().replace(/-/g, "").slice(0, 12);
export const key = (): string => `k-${randomUUID()}`;
export const slug = (): string => `org-${uid()}`;
export const email = (tag = "u"): string => `${tag}-${uid()}@example.com`;

export interface Account {
  user: User;
  token: string;
  email: string;
  password: string;
  name: string;
}

export async function register(opts: { email?: string; password?: string; name?: string } = {}): Promise<Account> {
  const e = opts.email ?? email();
  const password = opts.password ?? PASSWORD;
  const name = opts.name ?? `Person ${uid()}`;
  const body = expectOk(await api<{ user: User; token: string }>("POST", "/api/auth/register", { body: { email: e, password, name } }), 201);
  return { user: body.user, token: body.token, email: e, password, name };
}

export async function createOrg(token: string, name = `Org ${uid()}`): Promise<Org> {
  return expectOk(await api<{ org: Org }>("POST", "/api/orgs", { token, body: { name, slug: slug() } }), 201).org;
}

export async function addMember(ownerToken: string, orgId: string, memberEmail: string, role: "owner" | "staff"): Promise<Member> {
  return expectOk(await api<Member>("POST", `/api/orgs/${orgId}/members`, { token: ownerToken, body: { email: memberEmail, role } }), 201);
}

export function eventBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: `Event ${uid()}`,
    description: "A conformance test event",
    timezone: "America/Toronto",
    starts_at_local: "2031-06-01T19:00",
    ends_at_local: "2031-06-01T23:00",
    ...overrides,
  };
}

export async function createEvent(token: string, orgId: string, overrides: Record<string, unknown> = {}): Promise<Event> {
  return expectOk(await api<{ event: Event }>("POST", `/api/orgs/${orgId}/events`, { token, body: eventBody(overrides) }), 201).event;
}

export function ticketTypeBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: `GA ${uid()}`, price_cents: 2500, quantity: 100, ...overrides };
}

export async function createTicketType(token: string, orgId: string, eventId: string, overrides: Record<string, unknown> = {}): Promise<TicketType> {
  return expectOk(
    await api<{ ticket_type: TicketType }>("POST", `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body: ticketTypeBody(overrides) }),
    201,
  ).ticket_type;
}

export async function publish(token: string, orgId: string, eventId: string): Promise<Event> {
  return expectOk(await api<{ event: Event }>("POST", `/api/orgs/${orgId}/events/${eventId}/publish`, { token })).event;
}

export interface World {
  owner: Account;
  staff: Account;
  buyer: Account;
  org: Org;
  event: Event;
  tt: TicketType;
}

export interface WorldOpts {
  event?: Record<string, unknown>;
  tt?: Record<string, unknown>;
  publish?: boolean;
}

export async function world(opts: WorldOpts = {}): Promise<World> {
  const [owner, staff, buyer] = await Promise.all([register({ name: "Owner Person" }), register({ name: "Staff Person" }), register({ name: "Buyer Person" })]);
  const org = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, "staff");
  const event = await createEvent(owner.token, org.id, opts.event ?? {});
  const tt = await createTicketType(owner.token, org.id, event.id, opts.tt ?? {});
  const ev = opts.publish === false ? event : await publish(owner.token, org.id, event.id);
  return { owner, staff, buyer, org, event: ev, tt };
}

export function orderReq(token: string, eventId: string, items: OrderItem[], idem: string | undefined = key()): Promise<Res<OrderBody>> {
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem, body: { items } });
}

export async function order(token: string, eventId: string, items: OrderItem[]): Promise<OrderBody> {
  return expectOk(await orderReq(token, eventId, items), 201);
}

export function payReq(token: string, orderId: string, card = CARD_OK): Promise<Res<OrderBody>> {
  return api<OrderBody>("POST", `/api/orders/${orderId}/pay`, { token, body: { card_number: card } });
}

export async function paidOrder(token: string, eventId: string, items: OrderItem[]): Promise<OrderBody> {
  const o = await order(token, eventId, items);
  if (o.order.status === "paid") return o;
  return expectOk(await payReq(token, o.order.id));
}

export async function ticketType(token: string, orgId: string, eventId: string, ttId: string): Promise<TicketType> {
  const body = expectOk(await api<EventBody>("GET", `/api/orgs/${orgId}/events/${eventId}`, { token }));
  const tt = body.ticket_types.find((t) => t.id === ttId);
  if (!tt) throw new Error(`ticket type ${ttId} missing from event ${eventId}`);
  return tt;
}

export function refundReq(token: string, orgId: string, orderId: string, ticketIds: string[], idem: string | undefined = key()): Promise<Res<{ refund: Refund; order: Order }>> {
  return api<{ refund: Refund; order: Order }>("POST", `/api/orgs/${orgId}/orders/${orderId}/refunds`, { token, idem, body: { ticket_ids: ticketIds } });
}

export async function ledger(token: string, orgId: string, query = ""): Promise<{ items: LedgerEntry[]; next_cursor: string | null; summary: Summary }> {
  return expectOk(await api<{ items: LedgerEntry[]; next_cursor: string | null; summary: Summary }>("GET", `/api/orgs/${orgId}/ledger${query}`, { token }));
}

export function pastLocal(daysAgo = 2): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return d.toISOString().slice(0, 16);
}

export function futureIso(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}
