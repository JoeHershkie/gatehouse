import { subtreeIds, type OrgAccess } from "../../shared/access.ts";
import type { TeamRow } from "../../shared/serialize.ts";

export function mayAddToTeam(a: OrgAccess, target: OrgAccess, teamId: string, teams: readonly TeamRow[]): boolean {
  if (a.isOwner) return true;
  const scope = new Set<string>();
  for (const t of a.teams) {
    if (t.role !== "lead") continue;
    const subtree = subtreeIds(teams, [t.teamId]);
    if (subtree.includes(teamId)) for (const id of subtree) scope.add(id);
  }
  return target.teams.some((t) => scope.has(t.teamId));
}

export function mayRemoveFromTeam(a: OrgAccess, target: OrgAccess): boolean {
  return a.isOwner || target.teams.length > 1;
}
