import { many, one, type Queryable } from "../../shared/db.ts";
import { newId } from "../../shared/ids.ts";
import type { TeamRow, UserRow } from "../../shared/serialize.ts";
import type { TeamRole } from "../../shared/types.ts";

export type TeamRowSeq = TeamRow & { seq: number };
export type MemberRowSeq = UserRow & { role: TeamRole; seq: number };

const TEAM_COLUMNS = "id, seq, org_id, name, parent_team_id, depth, created_at";

export async function lockOrg(db: Queryable, orgId: string): Promise<void> {
  await db.query("SELECT id FROM orgs WHERE id = $1 FOR NO KEY UPDATE", [orgId]);
}

export function findTeam(db: Queryable, orgId: string, teamId: string): Promise<TeamRowSeq | undefined> {
  return one<TeamRowSeq>(db, `SELECT ${TEAM_COLUMNS} FROM teams WHERE id = $1 AND org_id = $2`, [teamId, orgId]);
}

export function listTeams(db: Queryable, orgId: string, afterSeq: number, limit: number): Promise<TeamRowSeq[]> {
  return many<TeamRowSeq>(db, `SELECT ${TEAM_COLUMNS} FROM teams WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, [orgId, afterSeq, limit]);
}

export function insertTeam(db: Queryable, orgId: string, name: string, parentId: string | null, depth: number): Promise<TeamRowSeq | undefined> {
  return one<TeamRowSeq>(
    db,
    `INSERT INTO teams (id, org_id, name, parent_team_id, depth) VALUES ($1, $2, $3, $4, $5) RETURNING ${TEAM_COLUMNS}`,
    [newId(), orgId, name, parentId, depth],
  );
}

export async function moveTeam(db: Queryable, orgId: string, teamId: string, parentId: string | null, delta: number, subtree: string[]): Promise<void> {
  await db.query(
    `UPDATE teams SET depth = depth + $3, parent_team_id = CASE WHEN id = $2 THEN $4 ELSE parent_team_id END
      WHERE org_id = $1 AND id = ANY($5::text[])`,
    [orgId, teamId, delta, parentId, subtree],
  );
}

export function renameTeam(db: Queryable, teamId: string, name: string): Promise<TeamRowSeq | undefined> {
  return one<TeamRowSeq>(db, `UPDATE teams SET name = $2 WHERE id = $1 RETURNING ${TEAM_COLUMNS}`, [teamId, name]);
}

export async function teamHasContents(db: Queryable, teamId: string): Promise<boolean> {
  const row = await one<{ found: boolean }>(
    db,
    `SELECT EXISTS (SELECT 1 FROM teams WHERE parent_team_id = $1) OR EXISTS (SELECT 1 FROM events WHERE team_id = $1) AS found`,
    [teamId],
  );
  return row?.found ?? false;
}

export async function deleteTeam(db: Queryable, teamId: string): Promise<void> {
  await db.query("DELETE FROM teams WHERE id = $1", [teamId]);
}

export function listMembers(db: Queryable, teamId: string, afterSeq: number, limit: number): Promise<MemberRowSeq[]> {
  return many<MemberRowSeq>(
    db,
    `SELECT u.id, u.email, u.name, u.created_at, tm.role, tm.seq
       FROM team_memberships tm JOIN users u ON u.id = tm.user_id
      WHERE tm.team_id = $1 AND tm.seq > $2 ORDER BY tm.seq LIMIT $3`,
    [teamId, afterSeq, limit],
  );
}

export function findUser(db: Queryable, userId: string): Promise<UserRow | undefined> {
  return one<UserRow>(db, "SELECT id, email, name, created_at FROM users WHERE id = $1", [userId]);
}

export async function insertMember(db: Queryable, team: TeamRow, userId: string, role: TeamRole): Promise<void> {
  await db.query("INSERT INTO team_memberships (team_id, org_id, user_id, role) VALUES ($1, $2, $3, $4)", [team.id, team.org_id, userId, role]);
}

export async function deleteMember(db: Queryable, teamId: string, userId: string): Promise<void> {
  await db.query("DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2", [teamId, userId]);
}
