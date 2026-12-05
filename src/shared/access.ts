import { forbidden, notFound } from "./errors.ts";
import { one, type Queryable } from "./db.ts";
import type { Role } from "./types.ts";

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
