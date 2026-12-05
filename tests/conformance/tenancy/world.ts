import assert from "node:assert/strict";
import { idem, ok, send, tag } from "./http.ts";
import type { Reply } from "./http.ts";

export const CARD_OK = "4242424242424242";
export const PASSWORD = "tenancy-password-1";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

export interface Person {
  id: string;
  email: string;
  name: string;
  token: string;
}

export interface Ticket {
  id: string;
  code?: string;
  status: string;
  holder_email: string;
  event_id: string;
}

export interface Order {
  id: string;
  user_id: string;
  event_id: string;
  status: string;
}

export interface Side {
  org: { id: string; slug: string };
  owner: Person;
  staff: Person;
  staff2: Person;
  buyer: Person;
  eventId: string;
  ttId: string;
  ttName: string;
  draftId: string;
  draftTtId: string;
  pending: Order;
  paid: Order;
  ticket: Ticket & { code: string };
  webhookId: string;
  teamId: string;
  promoId: string;
}

export interface World {
  a: Side;
  b: Side;
  stranger: Person;
  loggedOut: string;
}

export async function person(label = "p"): Promise<Person> {
  const email = `${label}-${tag()}@example.com`;
  const name = `Tenancy ${label} ${tag()}`;
  const body = ok<{ user: { id: string }; token: string }>(
    await send("POST", "/api/auth/register", { body: { email, password: PASSWORD, name } }),
    201,
    "register",
  );
  return { id: body.user.id, email, name, token: body.token };
}

export async function makeOrg(owner: Person): Promise<{ id: string; slug: string }> {
  const slug = `ten-${tag()}`;
  const body = ok<{ org: { id: string; slug: string } }>(await send("POST", "/api/orgs", { token: owner.token, body: { name: `Tenancy ${slug}`, slug } }), 201, "create org");
  return { id: body.org.id, slug: body.org.slug };
}

export async function join(owner: Person, orgId: string, who: Person, role: "owner" | "staff"): Promise<void> {
  ok(await send("POST", `/api/orgs/${orgId}/members`, { token: owner.token, body: { email: who.email, role } }), 201, "add member");
}

export function eventBody(): Record<string, unknown> {
  return {
    title: `Tenancy event ${tag()}`,
    description: "tenancy suite",
    timezone: "America/Toronto",
    starts_at_local: "2031-06-01T19:00",
    ends_at_local: "2031-06-01T23:00",
  };
}

export function ttBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: `GA ${tag()}`, price_cents: 2500, quantity: 50, ...over };
}

export async function makeEvent(token: string, orgId: string, publish: boolean, tt: Record<string, unknown> = {}): Promise<{ eventId: string; ttId: string; ttName: string }> {
  const ev = ok<{ event: { id: string } }>(await send("POST", `/api/orgs/${orgId}/events`, { token, body: eventBody() }), 201, "create event");
  const body = ttBody(tt);
  const t = ok<{ ticket_type: { id: string } }>(
    await send("POST", `/api/orgs/${orgId}/events/${ev.event.id}/ticket-types`, { token, body }),
    201,
    "create ticket type",
  );
  if (publish) ok(await send("POST", `/api/orgs/${orgId}/events/${ev.event.id}/publish`, { token }), 200, "publish");
  return { eventId: ev.event.id, ttId: t.ticket_type.id, ttName: String(body.name) };
}

export async function order(buyer: Person, eventId: string, ttId: string, quantity = 1): Promise<Order> {
  return ok<{ order: Order }>(
    await send("POST", `/api/events/${eventId}/orders`, { token: buyer.token, idem: idem(), body: { items: [{ ticket_type_id: ttId, quantity }] } }),
    201,
    "create order",
  ).order;
}

export async function pay(buyer: Person, orderId: string): Promise<{ order: Order; tickets: Ticket[] }> {
  return ok(await send("POST", `/api/orders/${orderId}/pay`, { token: buyer.token, body: { card_number: CARD_OK } }), 200, "pay");
}

export async function webhook(owner: Person, orgId: string): Promise<string> {
  let last: Reply | undefined;
  for (let i = 0; i < 5; i++) {
    last = await send("POST", `/api/orgs/${orgId}/webhooks`, { token: owner.token, body: { url: `https://example.com/hooks/${tag()}`, events: ["event.cancelled"] } });
    if (last.status !== 400) break;
  }
  return ok<{ webhook: { id: string } }>(last as Reply, 201, "create webhook").webhook.id;
}

export async function team(owner: Person, orgId: string, parent: string | null = null): Promise<string> {
  return ok<{ team: { id: string } }>(await send("POST", `/api/orgs/${orgId}/teams`, { token: owner.token, body: { name: `Tenancy team ${tag()}`, parent_team_id: parent } }), 201, "create team").team.id;
}

export async function placeIn(owner: Person, orgId: string, teamId: string, userId: string, role: "lead" | "member"): Promise<void> {
  ok(await send("POST", `/api/orgs/${orgId}/teams/${teamId}/members`, { token: owner.token, body: { user_id: userId, role } }), 201, "add team member");
}

export const promoCode = (): string => `TEN-${tag().toUpperCase()}`;

export async function promo(token: string, orgId: string, eventId: string): Promise<string> {
  return ok<{ promo_code: { id: string } }>(
    await send("POST", `/api/orgs/${orgId}/events/${eventId}/promo-codes`, { token, body: { code: promoCode(), discount_type: "percent", discount_value: 10 } }),
    201,
    "create promo code",
  ).promo_code.id;
}

async function side(): Promise<Side> {
  const [owner, staff, staff2, buyer] = await Promise.all([person("owner"), person("staff"), person("staff2"), person("buyer")]);
  const org = await makeOrg(owner);
  await join(owner, org.id, staff, "staff");
  await join(owner, org.id, staff2, "staff");
  const live = await makeEvent(owner.token, org.id, true);
  const draft = await makeEvent(owner.token, org.id, false);
  const pending = await order(buyer, live.eventId, live.ttId);
  const bought = await order(buyer, live.eventId, live.ttId, 2);
  const paid = await pay(buyer, bought.id);
  const first = paid.tickets[0];
  if (!first?.code) throw new Error("a paid order must return its tickets with codes to the buyer");
  const hookId = await webhook(owner, org.id);
  const teamId = await team(owner, org.id);
  await placeIn(owner, org.id, teamId, staff2.id, "member");
  const promoId = await promo(owner.token, org.id, live.eventId);
  return {
    org,
    owner,
    staff,
    staff2,
    buyer,
    eventId: live.eventId,
    ttId: live.ttId,
    ttName: live.ttName,
    draftId: draft.eventId,
    draftTtId: draft.ttId,
    pending,
    paid: paid.order,
    ticket: { ...first, code: first.code },
    webhookId: hookId,
    teamId,
    promoId,
  };
}

export async function world(): Promise<World> {
  const [a, b, stranger, gone] = await Promise.all([side(), side(), person("stranger"), person("gone")]);
  ok(await send("POST", "/api/auth/logout", { token: gone.token }), 204, "logout");
  return { a, b, stranger, loggedOut: gone.token };
}

export function csvForm(ttName: string): FormData {
  const f = new FormData();
  f.append("file", new Blob([`email,name,ticket_type\nimported-${tag()}@example.com,Imported Person,${ttName}\n`], { type: "text/csv" }), "attendees.csv");
  return f;
}

export function pngForm(): FormData {
  const f = new FormData();
  f.append("file", new Blob([PNG], { type: "image/png" }), "cover.png");
  return f;
}

async function all(path: string, token: string): Promise<unknown[]> {
  const out: unknown[] = [];
  let cursor: string | null = null;
  const sep = path.includes("?") ? "&" : "?";
  for (let i = 0; i < 50; i++) {
    const r = await send("GET", `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { token });
    const page = ok<{ items: unknown[]; next_cursor: string | null }>(r, 200, `snapshot ${path}`);
    out.push(...page.items);
    cursor = page.next_cursor;
    if (!cursor) break;
  }
  return out;
}

export async function snapshot(s: Side): Promise<string> {
  const t = s.owner.token;
  const base = `/api/orgs/${s.org.id}`;
  const events = (await all(`${base}/events`, t)) as { id: string }[];
  const details = await Promise.all(events.map(async (e) => ok(await send("GET", `${base}/events/${e.id}`, { token: t }), 200, "snapshot event")));
  const attendees = await Promise.all(events.map((e) => all(`${base}/events/${e.id}/attendees`, t)));
  const ledger = ok<{ summary: unknown }>(await send("GET", `${base}/ledger?limit=100`, { token: t }), 200, "snapshot ledger");
  const promos = await Promise.all(events.map((e) => all(`${base}/events/${e.id}/promo-codes`, t)));
  const teams = (await all(`${base}/teams`, t)) as { id: string }[];
  const teamMembers = await Promise.all(teams.map((x) => all(`${base}/teams/${x.id}/members`, t)));
  const orders = await Promise.all([s.pending.id, s.paid.id].map(async (id) => ok(await send("GET", `/api/orders/${id}`, { token: s.buyer.token }), 200, "snapshot order")));
  return JSON.stringify({
    org: ok(await send("GET", base, { token: t }), 200, "snapshot org"),
    members: await all(`${base}/members`, t),
    events: details,
    attendees,
    promos,
    teams,
    teamMembers,
    orgOrders: await all(`${base}/orders`, t),
    ledger: { items: await all(`${base}/ledger`, t), summary: ledger.summary },
    webhooks: await all(`${base}/webhooks`, t),
    orders,
  });
}

async function heldOrderExpired(sides: Side[]): Promise<boolean> {
  const states = await Promise.all(sides.map(async (s) => ok<{ order: Order }>(await send("GET", `/api/orders/${s.pending.id}`, { token: s.buyer.token }), 200, "held order").order.status));
  return states.includes("expired");
}

export async function unchanged(sides: Side[], act: () => Promise<void>, what: string): Promise<void> {
  const before = await Promise.all(sides.map(snapshot));
  await act();
  const after = await Promise.all(sides.map(snapshot));
  if (after.every((a, i) => a === before[i]) || !(await heldOrderExpired(sides))) {
    sides.forEach((s, i) => assert.equal(after[i], before[i], `org ${s.org.id} changed after ${what}`));
    return;
  }
  const settled = await Promise.all(sides.map(snapshot));
  await act();
  const again = await Promise.all(sides.map(snapshot));
  sides.forEach((s, i) => assert.equal(again[i], settled[i], `org ${s.org.id} changed after ${what}, repeated once its held order had expired`));
}

export async function freshHold(s: Side): Promise<Side> {
  return { ...s, pending: await order(s.buyer, s.eventId, s.ttId) };
}
