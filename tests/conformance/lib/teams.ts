import { api, expectOk, listAll } from "./http.ts";
import type { Res } from "./http.ts";
import { addMember, createEvent, createOrg, createTicketType, publish, register } from "./fixtures.ts";
import type { Account, Event, Org, TicketType, User } from "./fixtures.ts";

export interface Team {
  id: string;
  org_id: string;
  name: string;
  parent_team_id: string | null;
  created_at: string;
}

export type TeamRole = "lead" | "member";

export interface TeamMember {
  user: User;
  role: string;
}

export interface AddedMember {
  team_id: string;
  user: User;
  role: string;
}

export type TeamEvent = Event & { team_id: string | null };

export function createTeamReq(token: string, orgId: string, body: unknown): Promise<Res<{ team: Team }>> {
  return api<{ team: Team }>("POST", `/api/orgs/${orgId}/teams`, { token, body });
}

export async function createTeam(token: string, orgId: string, parentTeamId: string | null = null, name = `Team ${Math.random().toString(36).slice(2, 8)}`): Promise<Team> {
  const body = parentTeamId === null ? { name } : { name, parent_team_id: parentTeamId };
  return expectOk(await createTeamReq(token, orgId, body), 201).team;
}

export function patchTeamReq(token: string, orgId: string, teamId: string, body: unknown): Promise<Res<{ team: Team }>> {
  return api<{ team: Team }>("PATCH", `/api/orgs/${orgId}/teams/${teamId}`, { token, body });
}

export function deleteTeamReq(token: string, orgId: string, teamId: string): Promise<Res<unknown>> {
  return api<unknown>("DELETE", `/api/orgs/${orgId}/teams/${teamId}`, { token });
}

export function addTeamMemberReq(token: string, orgId: string, teamId: string, userId: unknown, role: unknown): Promise<Res<AddedMember>> {
  return api<AddedMember>("POST", `/api/orgs/${orgId}/teams/${teamId}/members`, { token, body: { user_id: userId, role } });
}

export async function addTeamMember(token: string, orgId: string, teamId: string, userId: string, role: TeamRole): Promise<AddedMember> {
  return expectOk(await addTeamMemberReq(token, orgId, teamId, userId, role), 201);
}

export function removeTeamMemberReq(token: string, orgId: string, teamId: string, userId: string): Promise<Res<unknown>> {
  return api<unknown>("DELETE", `/api/orgs/${orgId}/teams/${teamId}/members/${userId}`, { token });
}

export function listTeams(token: string, orgId: string): Promise<Team[]> {
  return listAll<Team>(`/api/orgs/${orgId}/teams`, token);
}

export function listTeamMembers(token: string, orgId: string, teamId: string): Promise<TeamMember[]> {
  return listAll<TeamMember>(`/api/orgs/${orgId}/teams/${teamId}/members`, token);
}

export async function staffOf(owner: Account, orgId: string): Promise<Account> {
  const a = await register();
  await addMember(owner.token, orgId, a.email, "staff");
  return a;
}

export interface Placed {
  event: TeamEvent;
  tt: TicketType;
}

export async function placedEvent(token: string, orgId: string, teamId: string | null, opts: { publish?: boolean; price_cents?: number; quantity?: number } = {}): Promise<Placed> {
  const event = (await createEvent(token, orgId, teamId === null ? {} : { team_id: teamId })) as TeamEvent;
  const tt = await createTicketType(token, orgId, event.id, { price_cents: opts.price_cents ?? 2500, quantity: opts.quantity ?? 100 });
  const ev = opts.publish === false ? event : ((await publish(token, orgId, event.id)) as TeamEvent);
  return { event: ev, tt };
}

export interface Tree {
  toronto: Team;
  music: Team;
  sports: Team;
  jazz: Team;
}

export interface TreeEvents {
  none: Placed;
  toronto: Placed;
  music: Placed;
  sports: Placed;
  jazz: Placed;
}

export interface TreePeople {
  plain: Account;
  leadToronto: Account;
  memberToronto: Account;
  leadMusic: Account;
  memberMusic: Account;
  memberJazz: Account;
  leadSports: Account;
  memberSports: Account;
}

export interface TeamWorld {
  owner: Account;
  buyer: Account;
  outsider: Account;
  org: Org;
  teams: Tree;
  events: TreeEvents;
  people: TreePeople;
}

export async function teamWorld(): Promise<TeamWorld> {
  const owner = await register({ name: "Org Owner" });
  const org = await createOrg(owner.token);
  const [buyer, outsider] = await Promise.all([register({ name: "Buyer" }), register({ name: "Outsider" })]);
  const staffList = await Promise.all(Array.from({ length: 8 }, () => register({ name: "Team Staff" })));
  for (const s of staffList) await addMember(owner.token, org.id, s.email, "staff");
  const [plain, leadToronto, memberToronto, leadMusic, memberMusic, memberJazz, leadSports, memberSports] = staffList as [Account, Account, Account, Account, Account, Account, Account, Account];
  const toronto = await createTeam(owner.token, org.id, null, "Toronto");
  const music = await createTeam(owner.token, org.id, toronto.id, "Music");
  const sports = await createTeam(owner.token, org.id, toronto.id, "Sports");
  const jazz = await createTeam(owner.token, org.id, music.id, "Jazz");
  await addTeamMember(owner.token, org.id, toronto.id, leadToronto.user.id, "lead");
  await addTeamMember(owner.token, org.id, toronto.id, memberToronto.user.id, "member");
  await addTeamMember(owner.token, org.id, music.id, leadMusic.user.id, "lead");
  await addTeamMember(owner.token, org.id, music.id, memberMusic.user.id, "member");
  await addTeamMember(owner.token, org.id, jazz.id, memberJazz.user.id, "member");
  await addTeamMember(owner.token, org.id, sports.id, leadSports.user.id, "lead");
  await addTeamMember(owner.token, org.id, sports.id, memberSports.user.id, "member");
  const [none, tor, mus, spo, jaz] = await Promise.all([
    placedEvent(owner.token, org.id, null),
    placedEvent(owner.token, org.id, toronto.id),
    placedEvent(owner.token, org.id, music.id),
    placedEvent(owner.token, org.id, sports.id),
    placedEvent(owner.token, org.id, jazz.id),
  ]);
  return {
    owner,
    buyer,
    outsider,
    org,
    teams: { toronto, music, sports, jazz },
    events: { none, toronto: tor, music: mus, sports: spo, jazz: jaz },
    people: { plain, leadToronto, memberToronto, leadMusic, memberMusic, memberJazz, leadSports, memberSports },
  };
}

export type EventKey = keyof TreeEvents;
export type PersonKey = keyof TreePeople;

export const COVERS: Record<PersonKey, EventKey[]> = {
  plain: ["none", "toronto", "music", "sports", "jazz"],
  leadToronto: ["none", "toronto", "music", "sports", "jazz"],
  memberToronto: ["none", "toronto", "music", "sports", "jazz"],
  leadMusic: ["none", "music", "jazz"],
  memberMusic: ["none", "music", "jazz"],
  memberJazz: ["none", "jazz"],
  leadSports: ["none", "sports"],
  memberSports: ["none", "sports"],
};

export const LEADS: Record<PersonKey, EventKey[]> = {
  plain: [],
  leadToronto: ["toronto", "music", "sports", "jazz"],
  memberToronto: [],
  leadMusic: ["music", "jazz"],
  memberMusic: [],
  memberJazz: [],
  leadSports: ["sports"],
  memberSports: [],
};

export const EVENT_KEYS: EventKey[] = ["none", "toronto", "music", "sports", "jazz"];
export const PERSON_KEYS: PersonKey[] = ["plain", "leadToronto", "memberToronto", "leadMusic", "memberMusic", "memberJazz", "leadSports", "memberSports"];
