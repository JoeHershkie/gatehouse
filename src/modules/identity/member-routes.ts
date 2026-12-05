import type { FastifyReply } from "fastify";
import { orgAccess, requireOrgOwner, type OrgAccess } from "../../shared/access.ts";
import { type Client, type Pool, many, one, pgCode, withTx } from "../../shared/db.ts";
import { ApiError, forbidden, notFound } from "../../shared/errors.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type RouteDef } from "../../shared/route.ts";
import { serializeMember, type UserRow } from "../../shared/serialize.ts";
import type { Role } from "../../shared/types.ts";
import { noBody, parse } from "../../shared/validate.ts";
import { OwnershipLosses } from "./ownership-losses.ts";
import { AddMemberBody, MemberParams, OrgParams, PageQuery, UpdateMemberBody } from "./schemas.ts";

interface MemberRow extends UserRow {
  role: Role;
}

const MEMBER_SELECT = `SELECT u.id, u.email, u.name, u.created_at, m.role
  FROM memberships m JOIN users u ON u.id = m.user_id
 WHERE m.org_id = $1 AND m.user_id = $2`;

const ownershipLosses = new OwnershipLosses();

function arrivalTime(reply: FastifyReply): number {
  return performance.now() - reply.elapsedTime;
}

async function callerAccess(db: Pool, orgId: string, callerId: string): Promise<OrgAccess | null> {
  try {
    return await orgAccess(db, orgId, callerId);
  } catch (err) {
    if (err instanceof ApiError && err.code === "not_found") return null;
    throw err;
  }
}

async function authorizeChange(db: Pool, orgId: string, callerId: string, targetId: string, arrivedAt: number): Promise<void> {
  const access = await callerAccess(db, orgId, callerId);
  const ownerOnArrival = access?.isOwner === true || ownershipLosses.heldOwnerAt(orgId, callerId, arrivedAt);
  if (!access && !ownerOnArrival) throw notFound();
  if (!(await one<{ role: Role }>(db, "SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2", [orgId, targetId]))) {
    throw notFound("Not a member of this org");
  }
  if (!ownerOnArrival && access) requireOrgOwner(access);
}

async function changeMembership(db: Pool, orgId: string, callerId: string, targetId: string, newRole: Role | null): Promise<MemberRow> {
  const loss = ownershipLosses.track(orgId, targetId);
  try {
    const target = await withTx(db, async (tx) => {
      loss.unmark();
      if (!(await one(tx, "SELECT id FROM orgs WHERE id = $1 FOR NO KEY UPDATE", [orgId]))) throw notFound();
      const row = await one<MemberRow>(tx, MEMBER_SELECT, [orgId, targetId]);
      if (!row) throw notFound("Not a member of this org");
      const losesOwner = row.role === "owner" && newRole !== "owner";
      if (losesOwner) await assertNotLastOwner(tx, orgId);
      await assertStillOwner(tx, orgId, callerId);
      if (newRole === null) {
        await tx.query("DELETE FROM memberships WHERE org_id = $1 AND user_id = $2", [orgId, targetId]);
      } else if (newRole !== row.role) {
        await tx.query("UPDATE memberships SET role = $3 WHERE org_id = $1 AND user_id = $2", [orgId, targetId, newRole]);
      }
      if (losesOwner) loss.mark();
      return row;
    });
    loss.settle(true);
    return target;
  } catch (err) {
    loss.settle(false);
    throw err;
  }
}

async function assertStillOwner(tx: Client, orgId: string, callerId: string): Promise<void> {
  const me = await one<{ role: Role }>(tx, "SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2", [orgId, callerId]);
  if (!me) throw notFound();
  if (me.role !== "owner") throw forbidden();
}

async function assertNotLastOwner(tx: Client, orgId: string): Promise<void> {
  const owners = await one<{ n: number }>(tx, "SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND role = 'owner'", [orgId]);
  if ((owners?.n ?? 0) <= 1) throw new ApiError("last_owner", "An org must keep at least one owner");
}

export const memberRoutes: RouteDef[] = [
  {
    method: "GET",
    url: "/api/orgs/:orgId/members",
    auth: "user",
    schema: { tags: ["members"], summary: "Members of an org", params: OrgParams, querystring: PageQuery },
    handler: async (req, _reply, ctx) => {
      const me = caller(req);
      const { orgId = "" } = pathParams(req);
      await orgAccess(ctx.db, orgId, me.id);
      const scope = `org-members:${orgId}`;
      const page = parsePage(req.query, scope);
      const rows = await many<MemberRow & { seq: number }>(
        ctx.db,
        `SELECT u.id, u.email, u.name, u.created_at, m.role, m.seq
           FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id = $1 AND m.seq > $2
          ORDER BY m.seq LIMIT $3`,
        [orgId, page.afterSeq, page.limit + 1],
      );
      return toPage(rows, page, scope, (r) => serializeMember(r, r.role));
    },
  },
  {
    method: "POST",
    url: "/api/orgs/:orgId/members",
    auth: "user",
    schema: { tags: ["members"], summary: "Add an existing user to an org (owner only)", params: OrgParams, body: AddMemberBody },
    handler: async (req, reply, ctx) => {
      const me = caller(req);
      const { orgId = "" } = pathParams(req);
      requireOrgOwner(await orgAccess(ctx.db, orgId, me.id));
      const body = parse(AddMemberBody, req.body);
      const user = await one<UserRow>(ctx.db, "SELECT id, email, name, created_at FROM users WHERE email_lower = lower($1)", [body.email]);
      if (!user) throw notFound("No user with this email");
      try {
        await ctx.db.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)", [orgId, user.id, body.role]);
      } catch (err) {
        if (pgCode(err) === "23505") throw new ApiError("already_member", "This user is already a member of the org");
        if (pgCode(err) === "23503") throw notFound();
        throw err;
      }
      reply.code(201);
      return serializeMember(user, body.role);
    },
  },
  {
    method: "PATCH",
    url: "/api/orgs/:orgId/members/:userId",
    auth: "user",
    schema: { tags: ["members"], summary: "Change a member's role (owner only)", params: MemberParams, body: UpdateMemberBody },
    handler: async (req, reply, ctx) => {
      const me = caller(req);
      const { orgId = "", userId = "" } = pathParams(req);
      await authorizeChange(ctx.db, orgId, me.id, userId, arrivalTime(reply));
      const { role } = parse(UpdateMemberBody, req.body);
      return serializeMember(await changeMembership(ctx.db, orgId, me.id, userId, role), role);
    },
  },
  {
    method: "DELETE",
    url: "/api/orgs/:orgId/members/:userId",
    auth: "user",
    schema: { tags: ["members"], summary: "Remove a member (owner only)", params: MemberParams },
    handler: async (req, reply, ctx) => {
      const me = caller(req);
      const { orgId = "", userId = "" } = pathParams(req);
      await authorizeChange(ctx.db, orgId, me.id, userId, arrivalTime(reply));
      noBody(req.body);
      await changeMembership(ctx.db, orgId, me.id, userId, null);
      return reply.code(204).send();
    },
  },
];
