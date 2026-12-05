import assert from "node:assert/strict";
import { api, expectOk, listAll } from "./http.ts";
import type { Res } from "./http.ts";
import { paidOrder, register, world } from "./fixtures.ts";
import type { Account, OrderBody, Ticket, World, WorldOpts } from "./fixtures.ts";
import { parseCsv } from "./files.ts";

export type TicketBody = { ticket: Ticket };

export function transferReq(token: string | undefined, ticketId: string, body: unknown): Promise<Res<TicketBody>> {
  return api<TicketBody>("POST", `/api/tickets/${encodeURIComponent(ticketId)}/transfer`, { token, body });
}

export async function transfer(token: string, ticketId: string, toEmail: string): Promise<Ticket> {
  return expectOk(await transferReq(token, ticketId, { to_email: toEmail })).ticket;
}

export function ticketReq(token: string | undefined, ticketId: string): Promise<Res<TicketBody>> {
  return api<TicketBody>("GET", `/api/tickets/${encodeURIComponent(ticketId)}`, { token });
}

export async function held(token: string, ticketId: string): Promise<Ticket> {
  return expectOk(await ticketReq(token, ticketId)).ticket;
}

export function checkInReq(w: World, token: string, code: unknown): Promise<Res<TicketBody>> {
  return api<TicketBody>("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, { token, body: { code } });
}

export interface Sold extends World {
  paid: OrderBody;
  tickets: Ticket[];
}

export async function sold(quantity = 1, opts: WorldOpts = {}): Promise<Sold> {
  const w = await world(opts);
  const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity }]);
  assert.equal(paid.tickets.length, quantity, `a paid order of ${quantity} returns ${quantity} tickets`);
  for (const t of paid.tickets) assert.ok(t.code, "the buyer's paid order shows each ticket's code");
  return { ...w, paid, tickets: paid.tickets };
}

export function first(s: Sold): Ticket {
  const t = s.tickets[0];
  assert.ok(t, "the order has a ticket");
  return t;
}

export function recipient(name = "Recipient Person"): Promise<Account> {
  return register({ name });
}

export function shout(email: string): string {
  return email.toUpperCase();
}

export function sameEmail(actual: unknown, expected: string, what: string): void {
  assert.equal(typeof actual, "string", `${what} must be a string, got ${JSON.stringify(actual)}`);
  assert.equal((actual as string).toLowerCase(), expected.toLowerCase(), `${what}: expected ${expected}, got ${String(actual)}`);
}

export function noCode(t: Ticket | undefined, what: string): void {
  assert.ok(t, `${what}: ticket missing`);
  const c = (t as unknown as Record<string, unknown>).code;
  assert.ok(c === undefined || c === null, `${what} must not carry a code, got ${JSON.stringify(c)}`);
}

export function absent(raw: string, code: string | undefined, what: string): void {
  assert.ok(code, `${what}: a code to look for`);
  assert.ok(!raw.includes(code), `${what} contains the ticket code ${code}: ${raw.slice(0, 300)}`);
}

export async function startEvent(w: World): Promise<void> {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 16);
  expectOk(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { starts_at_local: ago(2), ends_at_local: ago(1) } }));
}

export function myTickets(token: string): Promise<Ticket[]> {
  return listAll<Ticket>("/api/me/tickets", token);
}

export function attendees(w: World): Promise<Ticket[]> {
  return listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);
}

export async function exportRows(w: World): Promise<{ raw: string; rows: Record<string, string>[] }> {
  const res = await api("GET", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees.csv`, { token: w.staff.token });
  assert.equal(res.status, 200, `${res.req}: expected 200, got ${res.status} ${res.text.slice(0, 200)}`);
  const [header, ...rest] = parseCsv(res.text).filter((r) => !(r.length === 1 && r[0] === ""));
  assert.ok(header, "the export has a header row");
  return { raw: res.text, rows: rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""]))) };
}
