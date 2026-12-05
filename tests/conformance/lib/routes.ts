import { api, expectOk } from "./http.ts";
import { CARD_OK, addMember, eventBody, key, order, register, slug, ticketTypeBody, world } from "./fixtures.ts";
import type { Account, World } from "./fixtures.ts";
import { ALLOWED_HOSTS } from "./webhooks.ts";

export type Access = "public" | "auth" | "member" | "orgStaff" | "owner" | "buyer";

export interface Ids {
  orgId: string;
  eventId: string;
  ttId: string;
  orderId: string;
  userId: string;
  webhookId: string;
  teamId: string;
  teamUserId: string;
}

export type BodyKind = "json" | "multipart" | "none";

export interface Route {
  method: string;
  path: string;
  access: Access;
  kind: BodyKind;
  idem?: boolean;
  body?: (ids: Ids) => unknown;
}

export const ROUTES: Route[] = [
  { method: "GET", path: "/api/health", access: "public", kind: "none" },
  { method: "POST", path: "/api/auth/register", access: "public", kind: "json", body: () => ({ email: `r-${key()}@example.com`, password: "long-enough-pw", name: "R" }) },
  { method: "POST", path: "/api/auth/login", access: "public", kind: "json", body: () => ({ email: `nobody-${key()}@example.com`, password: "long-enough-pw" }) },
  { method: "POST", path: "/api/auth/logout", access: "auth", kind: "none" },
  { method: "GET", path: "/api/me", access: "auth", kind: "none" },
  { method: "POST", path: "/api/orgs", access: "auth", kind: "json", body: () => ({ name: "Org", slug: slug() }) },
  { method: "GET", path: "/api/orgs", access: "auth", kind: "none" },
  { method: "GET", path: "/api/orgs/{orgId}", access: "member", kind: "none" },
  { method: "GET", path: "/api/orgs/{orgId}/members", access: "member", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/members", access: "owner", kind: "json", body: () => ({ email: `m-${key()}@example.com`, role: "staff" }) },
  { method: "PATCH", path: "/api/orgs/{orgId}/members/{userId}", access: "owner", kind: "json", body: () => ({ role: "staff" }) },
  { method: "DELETE", path: "/api/orgs/{orgId}/members/{userId}", access: "owner", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/events", access: "orgStaff", kind: "json", body: () => eventBody() },
  { method: "GET", path: "/api/orgs/{orgId}/events", access: "member", kind: "none" },
  { method: "GET", path: "/api/orgs/{orgId}/events/{eventId}", access: "member", kind: "none" },
  { method: "PATCH", path: "/api/orgs/{orgId}/events/{eventId}", access: "orgStaff", kind: "json", body: () => ({ title: "Renamed" }) },
  { method: "POST", path: "/api/orgs/{orgId}/events/{eventId}/publish", access: "orgStaff", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/events/{eventId}/cancel", access: "owner", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/events/{eventId}/ticket-types", access: "orgStaff", kind: "json", body: () => ticketTypeBody() },
  { method: "PATCH", path: "/api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}", access: "orgStaff", kind: "json", body: () => ({ name: "Renamed" }) },
  { method: "GET", path: "/api/events", access: "public", kind: "none" },
  { method: "GET", path: "/api/events/{eventId}", access: "public", kind: "none" },
  { method: "POST", path: "/api/events/{eventId}/orders", access: "auth", kind: "json", idem: true, body: (i) => ({ items: [{ ticket_type_id: i.ttId, quantity: 1 }] }) },
  { method: "POST", path: "/api/orders/{orderId}/pay", access: "buyer", kind: "json", body: () => ({ card_number: CARD_OK }) },
  { method: "POST", path: "/api/orders/{orderId}/cancel", access: "buyer", kind: "none" },
  { method: "GET", path: "/api/orders/{orderId}", access: "buyer", kind: "none" },
  { method: "GET", path: "/api/me/orders", access: "auth", kind: "none" },
  { method: "GET", path: "/api/me/tickets", access: "auth", kind: "none" },
  { method: "GET", path: "/api/orgs/{orgId}/orders", access: "orgStaff", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/orders/{orderId}/refunds", access: "owner", kind: "json", idem: true, body: () => ({ ticket_ids: [] }) },
  { method: "GET", path: "/api/orgs/{orgId}/ledger", access: "owner", kind: "none" },
  { method: "POST", path: "/api/events/{eventId}/ticket-types/{ttId}/waitlist", access: "auth", kind: "none" },
  { method: "DELETE", path: "/api/events/{eventId}/ticket-types/{ttId}/waitlist", access: "auth", kind: "none" },
  { method: "GET", path: "/api/events/{eventId}/ticket-types/{ttId}/waitlist/me", access: "auth", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/events/{eventId}/check-in", access: "orgStaff", kind: "json", body: () => ({ code: "no-such-code" }) },
  { method: "GET", path: "/api/orgs/{orgId}/events/{eventId}/attendees", access: "orgStaff", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/events/{eventId}/attendees/import", access: "orgStaff", kind: "multipart" },
  { method: "GET", path: "/api/orgs/{orgId}/events/{eventId}/attendees.csv", access: "orgStaff", kind: "none" },
  { method: "PUT", path: "/api/orgs/{orgId}/events/{eventId}/cover", access: "orgStaff", kind: "multipart" },
  { method: "GET", path: "/api/events/{eventId}/cover", access: "public", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/webhooks", access: "owner", kind: "json", body: () => ({ url: "https://example.com/hook", events: ["order.paid"] }) },
  { method: "GET", path: "/api/orgs/{orgId}/webhooks", access: "owner", kind: "none" },
  { method: "DELETE", path: "/api/orgs/{orgId}/webhooks/{webhookId}", access: "owner", kind: "none" },
  { method: "GET", path: "/api/orgs/{orgId}/webhooks/{webhookId}/deliveries", access: "owner", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/teams", access: "owner", kind: "json", body: () => ({ name: `Team ${key()}` }) },
  { method: "GET", path: "/api/orgs/{orgId}/teams", access: "member", kind: "none" },
  { method: "PATCH", path: "/api/orgs/{orgId}/teams/{teamId}", access: "owner", kind: "json", body: () => ({ name: "Renamed team" }) },
  { method: "DELETE", path: "/api/orgs/{orgId}/teams/{teamId}", access: "owner", kind: "none" },
  { method: "GET", path: "/api/orgs/{orgId}/teams/{teamId}/members", access: "member", kind: "none" },
  { method: "POST", path: "/api/orgs/{orgId}/teams/{teamId}/members", access: "owner", kind: "json", body: (i) => ({ user_id: i.teamUserId, role: "member" }) },
  { method: "DELETE", path: "/api/orgs/{orgId}/teams/{teamId}/members/{teamUserId}", access: "owner", kind: "none" },
];

const PLACEHOLDER_TEAM = "00000000-0000-4000-8000-0000000000aa";

export const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex",
);

export function fill(path: string, ids: Partial<Ids>): string {
  return path.replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent((ids as Record<string, string>)[k] ?? "missing"));
}

export function multipart(path: string): FormData {
  const fd = new FormData();
  if (path.endsWith("/cover")) fd.append("file", new Blob([PNG_1X1], { type: "image/png" }), "cover.png");
  else fd.append("file", new Blob(["email,name,ticket_type\n"], { type: "text/csv" }), "a.csv");
  return fd;
}

export interface CallOpts {
  token?: string | undefined;
  ids: Partial<Ids>;
}

export function call(route: Route, opts: CallOpts) {
  const path = fill(route.path, opts.ids);
  const ids = opts.ids as Ids;
  if (route.kind === "multipart") return api(route.method, path, { token: opts.token, raw: multipart(route.path) });
  if (route.kind === "json" && route.body) return api(route.method, path, { token: opts.token, body: route.body(ids), idem: route.idem ? key() : undefined });
  return api(route.method, path, { token: opts.token });
}

export interface Tenant {
  w: World;
  ids: Ids;
}

export async function tenant(): Promise<Tenant> {
  const w = await world();
  const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
  const host = ALLOWED_HOSTS[0];
  const url = host ? `http://${host}:9/hook` : "https://hooks.gatehouse-test.example/x";
  const hook = await api<{ webhook: { id: string } }>("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url, events: ["order.paid"] } });
  const webhookId = expectOk(hook, 201).webhook.id;
  const team = await api<{ team: { id: string } }>("POST", `/api/orgs/${w.org.id}/teams`, { token: w.owner.token, body: { name: "Tenant team" } });
  const teamId = team.status === 201 ? team.body.team.id : PLACEHOLDER_TEAM;
  if (team.status === 201) {
    await api("POST", `/api/orgs/${w.org.id}/teams/${teamId}/members`, { token: w.owner.token, body: { user_id: w.owner.user.id, role: "member" } });
  }
  return { w, ids: { orgId: w.org.id, eventId: w.event.id, ttId: w.tt.id, orderId: o.order.id, userId: w.staff.user.id, webhookId, teamId, teamUserId: w.owner.user.id } };
}

export async function extraStaff(w: World): Promise<Account> {
  const s = await register();
  await addMember(w.owner.token, w.org.id, s.email, "staff");
  return s;
}

export async function stillHealthy(token: string): Promise<void> {
  expectOk(await api("GET", "/api/health"));
  expectOk(await api("GET", "/api/me", { token }));
}
