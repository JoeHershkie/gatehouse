import { subtreeIds } from "../../shared/access.ts";
import { TEAM_MAX_DEPTH } from "../../shared/types.ts";

export interface TreeNode {
  id: string;
  parent_team_id: string | null;
  depth: number;
}

export type TreeError = "team_cycle" | "team_too_deep";
export type MovePlan = { depth: number; delta: number; subtree: string[] } | { error: TreeError };

export function childDepth(parent: TreeNode | null): number | { error: "team_too_deep" } {
  const depth = (parent?.depth ?? 0) + 1;
  return depth > TEAM_MAX_DEPTH ? { error: "team_too_deep" } : depth;
}

export function planMove(teams: readonly TreeNode[], teamId: string, parentId: string | null): MovePlan {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const team = byId.get(teamId);
  if (!team) throw new Error(`team ${teamId} is not in the tree`);
  const subtree = subtreeIds(teams, [teamId]);
  if (parentId !== null && subtree.includes(parentId)) return { error: "team_cycle" };
  const parent = parentId === null ? null : byId.get(parentId);
  if (parent === undefined) throw new Error(`team ${String(parentId)} is not in the tree`);
  const depth = (parent?.depth ?? 0) + 1;
  const delta = depth - team.depth;
  const deepest = Math.max(...subtree.map((id) => byId.get(id)?.depth ?? 0));
  if (deepest + delta > TEAM_MAX_DEPTH) return { error: "team_too_deep" };
  return { depth, delta, subtree };
}
