import { forbidden, notFound } from "./errors.ts";
import { many, one, type Queryable } from "./db.ts";
import type { EventRow, TeamRow } from "./serialize.ts";
import type { Role, TeamRole } from "./types.ts";

/** The caller's role in an org, or null when the org does not exist or the caller is not a member. */
export async function memberRole(db: Queryable, orgId: string, userId: string): Promise<Role | null> {
  const row = await one<{ role: Role }>(db, "SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2", [orgId, userId]);
  return row?.role ?? null;
}

/** 404 for a missing org or a non-member (never reveal another tenant's org); otherwise the caller's role. */
export async function requireMember(db: Queryable, orgId: string, userId: string): Promise<Role> {
  const role = await memberRole(db, orgId, userId);
  if (!role) throw notFound();
  return role;
}

/** 403 forbidden unless the member is an owner. Call after requireMember. */
export function requireOwner(role: Role): void {
  if (role !== "owner") throw forbidden();
}

/**
 * What one org member may see and do under Addendum A, built once per request by orgAccess. Every
 * org-scoped route decides through the functions below, never by reading memberships or
 * team_memberships itself.
 * - covered: null when the caller sees every event of the org (an owner, or staff in no team);
 *   otherwise the teams whose events they cover (the subtrees of their teams). Events with no team
 *   are always covered.
 * - led: the teams whose events they lead and that they may manage (the subtrees of the teams where
 *   they are lead). An owner needs no team for anything: check isOwner first.
 */
export interface OrgAccess {
  orgId: string;
  userId: string;
  role: Role;
  isOwner: boolean;
  teams: { teamId: string; role: TeamRole }[];
  covered: string[] | null;
  led: string[];
}

export async function orgTeams(db: Queryable, orgId: string): Promise<TeamRow[]> {
  return many<TeamRow>(db, "SELECT id, org_id, name, parent_team_id, depth, created_at FROM teams WHERE org_id = $1 ORDER BY seq", [orgId]);
}

/** The given teams and all their descendants, from the org's team list. */
export function subtreeIds(teams: readonly Pick<TeamRow, "id" | "parent_team_id">[], roots: Iterable<string>): string[] {
  const children = new Map<string, string[]>();
  for (const t of teams) {
    if (t.parent_team_id === null) continue;
    const list = children.get(t.parent_team_id) ?? [];
    list.push(t.id);
    children.set(t.parent_team_id, list);
  }
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop() ?? "";
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return [...seen];
}

/** The caller's access in an org; 404 for a missing org or a non-member. */
export async function orgAccess(db: Queryable, orgId: string, userId: string): Promise<OrgAccess> {
  const role = await requireMember(db, orgId, userId);
  const teams = await many<{ teamId: string; role: TeamRole }>(
    db,
    `SELECT team_id AS "teamId", role FROM team_memberships WHERE org_id = $1 AND user_id = $2 ORDER BY seq`,
    [orgId, userId],
  );
  const base = { orgId, userId, role, isOwner: role === "owner", teams };
  if (teams.length === 0) return { ...base, covered: null, led: [] };
  const all = await orgTeams(db, orgId);
  const led = subtreeIds(all, teams.filter((t) => t.role === "lead").map((t) => t.teamId));
  if (role === "owner") return { ...base, covered: null, led };
  return { ...base, covered: subtreeIds(all, teams.map((t) => t.teamId)), led };
}

/** Rules 3, 4 and 6: whether the caller sees an event of their org with this team. */
export function seesEvent(a: OrgAccess, teamId: string | null): boolean {
  return a.isOwner || a.covered === null || teamId === null || a.covered.includes(teamId);
}

/** Whether the caller leads an event with this team (nobody leads an event with no team). */
export function leadsEvent(a: OrgAccess, teamId: string | null): boolean {
  return teamId !== null && a.led.includes(teamId);
}

/** Whether the caller is lead of at least one team: a lead may open the ledger and the webhook routes. */
export function isLead(a: OrgAccess): boolean {
  return a.teams.some((t) => t.role === "lead");
}

/** 403 unless the caller is an org owner. */
export function requireOrgOwner(a: OrgAccess): void {
  if (!a.isOwner) throw forbidden();
}

/** The event, when it is in the org and the caller sees it; 404 otherwise (rule 8). `lock` is e.g. "FOR NO KEY UPDATE". */
export async function requireVisibleEvent(db: Queryable, a: OrgAccess, eventId: string, lock = ""): Promise<EventRow> {
  const event = await one<EventRow>(db, `SELECT * FROM events WHERE id = $1 AND org_id = $2 ${lock}`, [eventId, a.orgId]);
  if (!event || !seesEvent(a, event.team_id)) throw notFound();
  return event;
}

/**
 * A SQL condition keeping only events the caller sees, for list queries and exports (rule 8).
 * `column` is the events.team_id column in the query; the team list is appended to `params`.
 */
export function visibleEventsSql(a: OrgAccess, column: string, params: unknown[]): string {
  if (a.isOwner || a.covered === null) return "TRUE";
  params.push(a.covered);
  return `(${column} IS NULL OR ${column} = ANY($${params.length}::text[]))`;
}

/** A SQL condition keeping only events the caller leads (an owner: every event), for the ledger. */
export function ledEventsSql(a: OrgAccess, column: string, params: unknown[]): string {
  if (a.isOwner) return "TRUE";
  params.push(a.led);
  return `(${column} = ANY($${params.length}::text[]))`;
}

/** Refunds: an owner, or a lead of the event; 403 otherwise. Call after the event is known to be visible. */
export function requireRefundRight(a: OrgAccess, eventTeamId: string | null): void {
  if (!a.isOwner && !leadsEvent(a, eventTeamId)) throw forbidden();
}

/** Ledger and webhook routes: an owner (whole org) or a lead (their own scope); 403 otherwise. */
export function requireOwnerOrLead(a: OrgAccess): void {
  if (!a.isOwner && !isLead(a)) throw forbidden();
}

/** Whether the caller may manage this team (create children, add and remove members): an owner, or a lead of it or an ancestor. */
export function managesTeam(a: OrgAccess, teamId: string): boolean {
  return a.isOwner || a.led.includes(teamId);
}

/** Event create: an owner or staff in no team may set any team of the org; staff in a team only one they cover, or none. */
export function mayCreateEventInTeam(a: OrgAccess, teamId: string | null): boolean {
  return seesEvent(a, teamId);
}

/** Moving an event between teams: an owner, or a lead of both the current and the new team; a lead never to no team. */
export function mayMoveEvent(a: OrgAccess, from: string | null, to: string | null): boolean {
  return a.isOwner || (from !== null && to !== null && a.led.includes(from) && a.led.includes(to));
}

/**
 * Lock the org row (FOR NO KEY UPDATE: other rows reference it) and read the caller's access again
 * under it. Every writer of the team tree, team memberships or an event's team goes through this, so
 * their checks and writes serialise per org and never act on access read before a concurrent change.
 */
export async function lockedOrgAccess(tx: Queryable, orgId: string, userId: string): Promise<OrgAccess> {
  if (!(await one(tx, "SELECT id FROM orgs WHERE id = $1 FOR NO KEY UPDATE", [orgId]))) throw notFound();
  return orgAccess(tx, orgId, userId);
}

/**
 * Adding `target` to `teamId`: an owner always; a lead only if the target is already in a team of the
 * subtree, of one of the caller's lead teams, that contains `teamId` (so only an owner adds a user to
 * their first team). Call after managesTeam.
 */
export function mayAddToTeam(a: OrgAccess, target: OrgAccess, teamId: string, teams: readonly Pick<TeamRow, "id" | "parent_team_id">[]): boolean {
  if (a.isOwner) return true;
  const scope = new Set<string>();
  for (const t of a.teams) {
    if (t.role !== "lead") continue;
    const subtree = subtreeIds(teams, [t.teamId]);
    if (subtree.includes(teamId)) for (const id of subtree) scope.add(id);
  }
  return target.teams.some((t) => scope.has(t.teamId));
}

/** Removing `target` from a team: an owner always; a lead only if it is not the target's last team in the org. Call after managesTeam. */
export function mayRemoveFromTeam(a: OrgAccess, target: OrgAccess): boolean {
  return a.isOwner || target.teams.length > 1;
}
