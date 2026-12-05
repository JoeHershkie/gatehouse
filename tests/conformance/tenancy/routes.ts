import { ghost, idem, send, tag } from "./http.ts";
import type { Reply } from "./http.ts";
import { CARD_OK, csvForm, eventBody, pngForm, ttBody } from "./world.ts";
import type { Side, World } from "./world.ts";

export type Access = "auth" | "team" | "owner" | "buyer" | "reader" | "holder";
export type Role = "owner" | "staff" | "buyer";

export interface Route {
  key: string;
  method: string;
  access: Access;
  who: string;
  perm: [string, string, string] | undefined;
  path: (o: Side, r: Side) => string;
  body?: (r: Side, w: World) => unknown;
  form?: (r: Side) => FormData;
  idem?: boolean;
  allowed?: { as: Role; status: number };
  nested: boolean;
}

const org = (o: Side) => `/api/orgs/${o.org.id}`;
const ev = (o: Side, r: Side) => `${org(o)}/events/${r.eventId}`;

const VIEW: [string, string, string] = ["C-116", "C-668", "C-118"];
const EDIT: [string, string, string] = ["C-119", "C-669", "C-121"];
const CANCEL: [string, string, string] = ["C-122", "C-123", "C-124"];
const DOOR: [string, string, string] = ["C-125", "C-670", "C-127"];
const MONEY: [string, string, string] = ["C-128", "C-671", "C-130"];
const MANAGE: [string, string, string] = ["C-131", "C-672", "C-133"];
const ORDER_VIEW: [string, string, string] = ["C-137", "C-673", "C-139"];
const ORDER_ACT: [string, string, string] = ["C-140", "C-141", "C-142"];
const TEAM_READ: [string, string, string] = ["C-597", "C-576", "C-637"];
const TEAM_OWN: [string, string, string] = ["C-597", "C-636", "C-637"];
const PROMO: [string, string, string] = ["C-597", "C-684", "C-685"];
const HOLDER: [string, string, string] = ["C-833", "C-834", "C-832"];
const team = (o: Side, r: Side) => `${org(o)}/teams/${r.teamId}`;

export const ROUTES: Route[] = [
  { key: "POST /api/auth/logout", method: "POST", access: "auth", who: "C-156", perm: undefined, path: () => "/api/auth/logout", nested: false },
  { key: "GET /api/me", method: "GET", access: "auth", who: "C-158", perm: undefined, path: () => "/api/me", allowed: { as: "buyer", status: 200 }, nested: false },
  {
    key: "POST /api/orgs",
    method: "POST",
    access: "auth",
    who: "C-162",
    perm: undefined,
    path: () => "/api/orgs",
    body: () => ({ name: "Tenancy new org", slug: `ten-${tag()}` }),
    allowed: { as: "buyer", status: 201 },
    nested: false,
  },
  { key: "GET /api/orgs", method: "GET", access: "auth", who: "C-166", perm: undefined, path: () => "/api/orgs", allowed: { as: "buyer", status: 200 }, nested: false },
  { key: "GET /api/me/orders", method: "GET", access: "auth", who: "C-301", perm: undefined, path: () => "/api/me/orders", allowed: { as: "buyer", status: 200 }, nested: false },
  { key: "GET /api/me/tickets", method: "GET", access: "auth", who: "C-304", perm: undefined, path: () => "/api/me/tickets", allowed: { as: "buyer", status: 200 }, nested: false },
  {
    key: "POST /api/events/{eventId}/orders",
    method: "POST",
    access: "auth",
    who: "C-290",
    perm: undefined,
    path: (_o, r) => `/api/events/${r.eventId}/orders`,
    body: (r) => ({ items: [{ ticket_type_id: r.ttId, quantity: 1 }] }),
    idem: true,
    allowed: { as: "buyer", status: 201 },
    nested: false,
  },
  { key: "POST /api/events/{eventId}/ticket-types/{ttId}/waitlist", method: "POST", access: "auth", who: "C-371", perm: undefined, path: (_o, r) => `/api/events/${r.eventId}/ticket-types/${r.ttId}/waitlist`, nested: false },
  { key: "DELETE /api/events/{eventId}/ticket-types/{ttId}/waitlist", method: "DELETE", access: "auth", who: "C-373", perm: undefined, path: (_o, r) => `/api/events/${r.eventId}/ticket-types/${r.ttId}/waitlist`, nested: false },
  { key: "GET /api/events/{eventId}/ticket-types/{ttId}/waitlist/me", method: "GET", access: "auth", who: "C-376", perm: undefined, path: (_o, r) => `/api/events/${r.eventId}/ticket-types/${r.ttId}/waitlist/me`, nested: false },

  { key: "GET /api/orgs/{orgId}", method: "GET", access: "team", who: "C-168", perm: VIEW, path: (o) => org(o), allowed: { as: "staff", status: 200 }, nested: false },
  { key: "GET /api/orgs/{orgId}/members", method: "GET", access: "team", who: "C-170", perm: VIEW, path: (o) => `${org(o)}/members`, allowed: { as: "staff", status: 200 }, nested: false },
  { key: "GET /api/orgs/{orgId}/events", method: "GET", access: "team", who: "C-216", perm: VIEW, path: (o) => `${org(o)}/events`, allowed: { as: "staff", status: 200 }, nested: false },
  { key: "GET /api/orgs/{orgId}/events/{eventId}", method: "GET", access: "team", who: "C-219", perm: VIEW, path: (o, r) => `${org(o)}/events/${r.draftId}`, allowed: { as: "staff", status: 200 }, nested: true },
  { key: "GET /api/orgs/{orgId}/orders", method: "GET", access: "team", who: "C-307", perm: VIEW, path: (o) => `${org(o)}/orders`, allowed: { as: "staff", status: 200 }, nested: false },
  {
    key: "POST /api/orgs/{orgId}/events",
    method: "POST",
    access: "team",
    who: "C-213",
    perm: EDIT,
    path: (o) => `${org(o)}/events`,
    body: () => eventBody(),
    allowed: { as: "staff", status: 201 },
    nested: false,
  },
  {
    key: "PATCH /api/orgs/{orgId}/events/{eventId}",
    method: "PATCH",
    access: "team",
    who: "C-222",
    perm: EDIT,
    path: ev,
    body: () => ({ title: "Hijacked title" }),
    allowed: { as: "staff", status: 200 },
    nested: true,
  },
  {
    key: "POST /api/orgs/{orgId}/events/{eventId}/publish",
    method: "POST",
    access: "team",
    who: "C-224",
    perm: EDIT,
    path: (o, r) => `${org(o)}/events/${r.draftId}/publish`,
    allowed: { as: "staff", status: 200 },
    nested: true,
  },
  {
    key: "POST /api/orgs/{orgId}/events/{eventId}/ticket-types",
    method: "POST",
    access: "team",
    who: "C-229",
    perm: EDIT,
    path: (o, r) => `${ev(o, r)}/ticket-types`,
    body: () => ttBody(),
    allowed: { as: "staff", status: 201 },
    nested: true,
  },
  {
    key: "PATCH /api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}",
    method: "PATCH",
    access: "team",
    who: "C-232",
    perm: EDIT,
    path: (o, r) => `${ev(o, r)}/ticket-types/${r.ttId}`,
    body: () => ({ price_cents: 1 }),
    allowed: { as: "staff", status: 200 },
    nested: true,
  },
  {
    key: "POST /api/orgs/{orgId}/events/{eventId}/check-in",
    method: "POST",
    access: "team",
    who: "C-426",
    perm: DOOR,
    path: (o, r) => `${ev(o, r)}/check-in`,
    body: (r) => ({ code: r.ticket.code }),
    allowed: { as: "staff", status: 200 },
    nested: true,
  },
  { key: "GET /api/orgs/{orgId}/events/{eventId}/attendees", method: "GET", access: "team", who: "C-430", perm: DOOR, path: (o, r) => `${ev(o, r)}/attendees`, allowed: { as: "staff", status: 200 }, nested: true },
  {
    key: "POST /api/orgs/{orgId}/events/{eventId}/attendees/import",
    method: "POST",
    access: "team",
    who: "C-433",
    perm: DOOR,
    path: (o, r) => `${ev(o, r)}/attendees/import`,
    form: (r) => csvForm(r.ttName),
    allowed: { as: "staff", status: 200 },
    nested: true,
  },
  { key: "GET /api/orgs/{orgId}/events/{eventId}/attendees.csv", method: "GET", access: "team", who: "C-435", perm: DOOR, path: (o, r) => `${ev(o, r)}/attendees.csv`, allowed: { as: "staff", status: 200 }, nested: true },
  {
    key: "PUT /api/orgs/{orgId}/events/{eventId}/cover",
    method: "PUT",
    access: "team",
    who: "C-438",
    perm: DOOR,
    path: (o, r) => `${ev(o, r)}/cover`,
    form: () => pngForm(),
    allowed: { as: "staff", status: 200 },
    nested: true,
  },

  {
    key: "POST /api/orgs/{orgId}/teams",
    method: "POST",
    access: "owner",
    who: "C-572 C-621",
    perm: TEAM_OWN,
    path: (o) => `${org(o)}/teams`,
    body: () => ({ name: `Tenancy root ${tag()}` }),
    allowed: { as: "owner", status: 201 },
    nested: false,
  },
  { key: "GET /api/orgs/{orgId}/teams", method: "GET", access: "team", who: "C-574 C-576", perm: TEAM_READ, path: (o) => `${org(o)}/teams`, allowed: { as: "staff", status: 200 }, nested: false },
  {
    key: "PATCH /api/orgs/{orgId}/teams/{teamId}",
    method: "PATCH",
    access: "owner",
    who: "C-577 C-579",
    perm: TEAM_OWN,
    path: team,
    body: () => ({ name: "Hijacked team" }),
    allowed: { as: "owner", status: 200 },
    nested: true,
  },
  { key: "DELETE /api/orgs/{orgId}/teams/{teamId}", method: "DELETE", access: "owner", who: "C-580 C-581", perm: TEAM_OWN, path: team, allowed: { as: "owner", status: 204 }, nested: true },
  {
    key: "GET /api/orgs/{orgId}/teams/{teamId}/members",
    method: "GET",
    access: "team",
    who: "C-582 C-583",
    perm: TEAM_READ,
    path: (o, r) => `${team(o, r)}/members`,
    allowed: { as: "staff", status: 200 },
    nested: true,
  },
  {
    key: "POST /api/orgs/{orgId}/teams/{teamId}/members",
    method: "POST",
    access: "owner",
    who: "C-584 C-624",
    perm: TEAM_OWN,
    path: (o, r) => `${team(o, r)}/members`,
    body: (r) => ({ user_id: r.staff.id, role: "lead" }),
    allowed: { as: "owner", status: 201 },
    nested: true,
  },
  {
    key: "DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}",
    method: "DELETE",
    access: "owner",
    who: "C-586 C-624",
    perm: TEAM_OWN,
    path: (o, r) => `${team(o, r)}/members/${r.staff2.id}`,
    allowed: { as: "owner", status: 204 },
    nested: true,
  },
  {
    key: "POST /api/orgs/{orgId}/events/{eventId}/promo-codes",
    method: "POST",
    access: "team",
    who: "C-686",
    perm: PROMO,
    path: (o, r) => `${ev(o, r)}/promo-codes`,
    body: () => ({ code: `TEN-${tag().toUpperCase()}`, discount_type: "amount", discount_value: 100 }),
    allowed: { as: "staff", status: 201 },
    nested: true,
  },
  { key: "GET /api/orgs/{orgId}/events/{eventId}/promo-codes", method: "GET", access: "team", who: "C-688", perm: PROMO, path: (o, r) => `${ev(o, r)}/promo-codes`, allowed: { as: "staff", status: 200 }, nested: true },
  {
    key: "PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}",
    method: "PATCH",
    access: "team",
    who: "C-690",
    perm: PROMO,
    path: (o, r) => `${ev(o, r)}/promo-codes/${r.promoId}`,
    body: () => ({ active: false }),
    allowed: { as: "staff", status: 200 },
    nested: true,
  },

  { key: "POST /api/orgs/{orgId}/events/{eventId}/cancel", method: "POST", access: "owner", who: "C-226", perm: CANCEL, path: (o, r) => `${ev(o, r)}/cancel`, allowed: { as: "owner", status: 200 }, nested: true },
  {
    key: "POST /api/orgs/{orgId}/members",
    method: "POST",
    access: "owner",
    who: "C-173",
    perm: MANAGE,
    path: (o) => `${org(o)}/members`,
    body: (_r, w) => ({ email: w.stranger.email, role: "owner" }),
    allowed: { as: "owner", status: 201 },
    nested: false,
  },
  {
    key: "PATCH /api/orgs/{orgId}/members/{userId}",
    method: "PATCH",
    access: "owner",
    who: "C-175",
    perm: MANAGE,
    path: (o, r) => `${org(o)}/members/${r.staff2.id}`,
    body: () => ({ role: "owner" }),
    allowed: { as: "owner", status: 200 },
    nested: true,
  },
  { key: "DELETE /api/orgs/{orgId}/members/{userId}", method: "DELETE", access: "owner", who: "C-177", perm: MANAGE, path: (o, r) => `${org(o)}/members/${r.staff2.id}`, allowed: { as: "owner", status: 204 }, nested: true },
  {
    key: "POST /api/orgs/{orgId}/orders/{orderId}/refunds",
    method: "POST",
    access: "owner",
    who: "C-677",
    perm: MONEY,
    path: (o, r) => `${org(o)}/orders/${r.paid.id}/refunds`,
    body: (r) => ({ ticket_ids: [r.ticket.id] }),
    idem: true,
    allowed: { as: "owner", status: 201 },
    nested: true,
  },
  { key: "GET /api/orgs/{orgId}/ledger", method: "GET", access: "owner", who: "C-678", perm: MONEY, path: (o) => `${org(o)}/ledger`, allowed: { as: "owner", status: 200 }, nested: false },
  {
    key: "POST /api/orgs/{orgId}/webhooks",
    method: "POST",
    access: "owner",
    who: "C-680",
    perm: MANAGE,
    path: (o) => `${org(o)}/webhooks`,
    body: () => ({ url: `https://example.com/hooks/${tag()}`, events: ["order.paid"] }),
    allowed: { as: "owner", status: 201 },
    nested: false,
  },
  { key: "GET /api/orgs/{orgId}/webhooks", method: "GET", access: "owner", who: "C-681", perm: MANAGE, path: (o) => `${org(o)}/webhooks`, allowed: { as: "owner", status: 200 }, nested: false },
  { key: "DELETE /api/orgs/{orgId}/webhooks/{webhookId}", method: "DELETE", access: "owner", who: "C-682", perm: MANAGE, path: (o, r) => `${org(o)}/webhooks/${r.webhookId}`, allowed: { as: "owner", status: 204 }, nested: true },
  {
    key: "GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries",
    method: "GET",
    access: "owner",
    who: "C-683",
    perm: MANAGE,
    path: (o, r) => `${org(o)}/webhooks/${r.webhookId}/deliveries`,
    allowed: { as: "owner", status: 200 },
    nested: true,
  },

  {
    key: "POST /api/orders/{orderId}/pay",
    method: "POST",
    access: "buyer",
    who: "C-293",
    perm: ORDER_ACT,
    path: (_o, r) => `/api/orders/${r.pending.id}/pay`,
    body: () => ({ card_number: CARD_OK }),
    allowed: { as: "buyer", status: 200 },
    nested: false,
  },
  { key: "POST /api/orders/{orderId}/cancel", method: "POST", access: "buyer", who: "C-295", perm: ORDER_ACT, path: (_o, r) => `/api/orders/${r.pending.id}/cancel`, allowed: { as: "buyer", status: 200 }, nested: false },
  { key: "GET /api/orders/{orderId}", method: "GET", access: "reader", who: "C-297 C-298", perm: ORDER_VIEW, path: (_o, r) => `/api/orders/${r.paid.id}`, allowed: { as: "staff", status: 200 }, nested: false },
  {
    key: "POST /api/tickets/{ticketId}/transfer",
    method: "POST",
    access: "holder",
    who: "C-828 C-829",
    perm: HOLDER,
    path: (_o, r) => `/api/tickets/${r.ticket.id}/transfer`,
    body: () => ({ to_email: `passed-${tag()}@example.com` }),
    allowed: { as: "buyer", status: 200 },
    nested: false,
  },
  { key: "GET /api/tickets/{ticketId}", method: "GET", access: "holder", who: "C-830 C-831", perm: HOLDER, path: (_o, r) => `/api/tickets/${r.ticket.id}`, allowed: { as: "buyer", status: 200 }, nested: false },
];

export function call(route: Route, token: string | undefined, o: Side, r: Side, w: World, extra: { headers?: Record<string, string> } = {}): Promise<Reply> {
  const init: Parameters<typeof send>[2] = { token, ...extra };
  if (route.body) init.body = route.body(r, w);
  if (route.form) init.form = route.form(r);
  if (route.idem) init.idem = idem();
  return send(route.method, route.path(o, r), init);
}

export function phantom(s: Side): Side {
  return {
    ...s,
    org: { id: ghost(), slug: `ten-${tag()}` },
    eventId: ghost(),
    ttId: ghost(),
    draftId: ghost(),
    draftTtId: ghost(),
    pending: { ...s.pending, id: ghost() },
    paid: { ...s.paid, id: ghost() },
    staff2: { ...s.staff2, id: ghost() },
    webhookId: ghost(),
    teamId: ghost(),
    promoId: ghost(),
    ticket: { ...s.ticket, id: ghost() },
  };
}

export function holder(s: Side, role: Role): string {
  return s[role].token;
}
