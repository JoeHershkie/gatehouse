import { ok, send, tag } from "./http.ts";
import { eventBody, join, makeOrg, order, pay, person, placeIn, team, ttBody, webhook } from "./world.ts";
import type { Order, Person, Ticket } from "./world.ts";

export type Spot = "event" | "ancestor" | "descendant" | "sibling" | "elsewhere";
export type Placement = "teamed" | "loose";

export interface Position {
  key: string;
  label: string;
  owner: boolean;
  spot?: Spot;
  role?: "lead" | "member";
  outside?: "attendee" | "foreign";
  former?: boolean;
}

const SPOT_LABEL: Record<Spot, string> = {
  event: "the event's team",
  ancestor: "an ancestor of the event's team",
  descendant: "a descendant of the event's team",
  sibling: "a sibling of the event's team",
  elsewhere: "a team apart from the event's branch",
};

const SPOTS: Spot[] = ["event", "ancestor", "descendant", "sibling", "elsewhere"];

export const POSITIONS: Position[] = [
  { key: "owner", label: "the org owner in no team", owner: true },
  { key: "owner-in-team", label: "an org owner who is a member of a sibling team", owner: true, spot: "sibling", role: "member" },
  { key: "loose", label: "staff in no team", owner: false },
  ...SPOTS.flatMap((spot) =>
    (["member", "lead"] as const).map((role) => ({ key: `${role}@${spot}`, label: `staff who is ${role} of ${SPOT_LABEL[spot]}`, owner: false, spot, role })),
  ),
  { key: "former-lead", label: "staff who led the event's team until the owner removed them from it", owner: false, former: true },
  { key: "attendee", label: "an attendee who bought a ticket to the event", owner: false, outside: "attendee" },
  { key: "foreign-owner", label: "another org's owner", owner: false, outside: "foreign" },
];

export function covers(p: Position, pl: Placement): boolean {
  if (p.outside) return false;
  return p.owner || p.spot === undefined || pl === "loose" || p.spot === "event" || p.spot === "ancestor";
}

export function leads(p: Position, pl: Placement): boolean {
  return !p.owner && p.role === "lead" && pl === "teamed" && (p.spot === "event" || p.spot === "ancestor");
}

export function isLead(p: Position): boolean {
  return !p.owner && p.role === "lead";
}

export interface Placed {
  eventId: string;
  ttId: string;
  ttName: string;
  paid: Order;
}

export interface TeamWorld {
  org: { id: string; slug: string };
  owner: Person;
  buyer: Person;
  people: Map<string, Person>;
  teams: Record<"root" | "event" | "child" | "sibling" | "apart", string>;
  placed: Record<Placement, Placed>;
  hookId: string;
}

export function spotTeam(tw: TeamWorld, spot: Spot): string {
  const map: Record<Spot, string> = { event: tw.teams.event, ancestor: tw.teams.root, descendant: tw.teams.child, sibling: tw.teams.sibling, elsewhere: tw.teams.apart };
  return map[spot];
}

export function who(tw: TeamWorld, p: Position): Person {
  const found = tw.people.get(p.key);
  if (!found) throw new Error(`no person for position ${p.key}`);
  return found;
}

export async function placedEvent(tw: Pick<TeamWorld, "org" | "owner">, teamId: string | null, publish: boolean): Promise<{ eventId: string; ttId: string; ttName: string }> {
  const t = tw.owner.token;
  const base = `/api/orgs/${tw.org.id}/events`;
  const ev = ok<{ event: { id: string } }>(await send("POST", base, { token: t, body: { ...eventBody(), team_id: teamId } }), 201, "create event in a team");
  const body = ttBody({ quantity: 100000, max_per_order: 10 });
  const tt = ok<{ ticket_type: { id: string } }>(await send("POST", `${base}/${ev.event.id}/ticket-types`, { token: t, body }), 201, "create ticket type");
  if (publish) ok(await send("POST", `${base}/${ev.event.id}/publish`, { token: t }), 200, "publish");
  return { eventId: ev.event.id, ttId: tt.ticket_type.id, ttName: String(body.name) };
}

export async function paidTicket(tw: TeamWorld, pl: Placement): Promise<{ order: Order; ticket: Ticket & { code: string } }> {
  const p = tw.placed[pl];
  const paid = await pay(tw.buyer, (await order(tw.buyer, p.eventId, p.ttId)).id);
  const t = paid.tickets[0];
  if (!t?.code) throw new Error("a paid order returns its ticket with a code to the buyer");
  return { order: paid.order, ticket: { ...t, code: t.code } };
}

export async function staffer(tw: TeamWorld, label: string): Promise<Person> {
  const p = await person(label);
  await join(tw.owner, tw.org.id, p, "staff");
  return p;
}

async function build(): Promise<TeamWorld> {
  const [owner, buyer] = await Promise.all([person("towner"), person("tbuyer")]);
  const org = await makeOrg(owner);
  const root = await team(owner, org.id);
  const [event, sibling, apart] = await Promise.all([team(owner, org.id, root), team(owner, org.id, root), team(owner, org.id)]);
  const child = await team(owner, org.id, event);
  const people = new Map<string, Person>();
  await Promise.all(
    POSITIONS.map(async (pos) => {
      if (pos.key === "owner") {
        people.set(pos.key, owner);
        return;
      }
      const p = await person(pos.key.replace(/[^a-z]/g, ""));
      if (pos.outside === "foreign") await makeOrg(p);
      if (!pos.outside) await join(owner, org.id, p, pos.owner ? "owner" : "staff");
      people.set(pos.key, p);
    }),
  );
  const tw: TeamWorld = { org, owner, buyer, people, teams: { root, event, child, sibling, apart }, placed: {} as Record<Placement, Placed>, hookId: "" };
  for (const pos of POSITIONS) {
    if (pos.spot && pos.role) await placeIn(owner, org.id, spotTeam(tw, pos.spot), who(tw, pos).id, pos.role);
    if (pos.former) await placeIn(owner, org.id, event, who(tw, pos).id, "lead");
  }
  const [teamed, loose] = await Promise.all([placedEvent(tw, event, true), placedEvent(tw, null, true)]);
  const [teamedPaid, loosePaid] = await Promise.all([teamed, loose].map(async (e) => (await pay(buyer, (await order(buyer, e.eventId, e.ttId)).id)).order));
  tw.placed = { teamed: { ...teamed, paid: teamedPaid as Order }, loose: { ...loose, paid: loosePaid as Order } };
  tw.hookId = await webhook(owner, org.id);
  for (const pos of POSITIONS) {
    if (pos.former) ok(await send("DELETE", `/api/orgs/${org.id}/teams/${event}/members/${who(tw, pos).id}`, { token: owner.token }), 204, "owner removes the lead from their only team");
    if (pos.outside === "attendee") await pay(who(tw, pos), (await order(who(tw, pos), teamed.eventId, teamed.ttId)).id);
  }
  return tw;
}

let shared: Promise<TeamWorld> | undefined;

export function teamWorld(): Promise<TeamWorld> {
  shared ??= build();
  return shared;
}

export const teamName = (): string => `Matrix team ${tag()}`;
