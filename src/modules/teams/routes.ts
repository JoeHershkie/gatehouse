import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { isLead, managesTeam, orgAccess, orgTeams, requireOrgOwner, type OrgAccess } from "../../shared/access.ts";
import { pgCode, withTx, type Client } from "../../shared/db.ts";
import { ApiError, forbidden, invalid, notFound } from "../../shared/errors.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext, type RouteDef } from "../../shared/route.ts";
import { serializeTeam, serializeTeamMember, serializeTeamMembership, type TeamRow } from "../../shared/serialize.ts";
import { noBody, parse } from "../../shared/validate.ts";
import { mayAddToTeam, mayRemoveFromTeam } from "./limits.ts";
import { AddTeamMemberBody, CreateTeamBody, PatchTeamBody } from "./schemas.ts";
import * as store from "./store.ts";
import { childDepth, planMove } from "./tree.ts";

const FK_VIOLATION = "23503";
const UNIQUE_VIOLATION = "23505";

function written<T>(row: T | undefined): T {
  if (row === undefined) throw new Error("write returned no row");
  return row;
}

function idOf(value: string): string {
  if (value.includes("\u0000")) throw notFound();
  return value;
}

function pathId(req: FastifyRequest, name: string): string {
  return idOf(pathParams(req)[name] ?? "");
}

async function memberAccess(req: FastifyRequest, ctx: AppContext): Promise<OrgAccess> {
  return orgAccess(ctx.db, pathId(req, "orgId"), caller(req).id);
}

async function underOrgLock<T>(req: FastifyRequest, ctx: AppContext, fn: (tx: Client, a: OrgAccess, teams: TeamRow[]) => Promise<T>): Promise<T> {
  const first = await memberAccess(req, ctx);
  return withTx(ctx.db, async (tx) => {
    await store.lockOrg(tx, first.orgId);
    const a = await orgAccess(tx, first.orgId, first.userId);
    return fn(tx, a, await orgTeams(tx, a.orgId));
  });
}

function pathTeam(req: FastifyRequest, teams: TeamRow[]): TeamRow {
  const id = pathId(req, "teamId");
  const team = teams.find((t) => t.id === id);
  if (!team) throw notFound();
  return team;
}

function bodyTeam(teams: TeamRow[], id: string | null): TeamRow | null {
  if (id === null) return null;
  const team = teams.find((t) => t.id === id);
  if (!team) throw notFound("No such team in this org");
  return team;
}

function refuse(error: { error: "team_cycle" | "team_too_deep" }): never {
  throw new ApiError(error.error);
}

async function createTeam(req: FastifyRequest, reply: FastifyReply, ctx: AppContext) {
  const team = await underOrgLock(req, ctx, async (tx, a, teams) => {
    if (!a.isOwner && !isLead(a)) throw forbidden();
    const body = parse(CreateTeamBody, req.body);
    const parent = bodyTeam(teams, body.parent_team_id ?? null);
    if (parent === null ? !a.isOwner : !managesTeam(a, parent.id)) throw forbidden();
    const depth = childDepth(parent);
    if (typeof depth !== "number") refuse(depth);
    return written(await store.insertTeam(tx, a.orgId, body.name, parent?.id ?? null, depth));
  });
  return reply.code(201).send({ team: serializeTeam(team) });
}

async function listTeams(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const a = await memberAccess(req, ctx);
  const scope = `teams:${a.orgId}`;
  const page = parsePage(req.query, scope);
  return toPage(await store.listTeams(ctx.db, a.orgId, page.afterSeq, page.limit + 1), page, scope, serializeTeam);
}

async function patchTeam(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const team = await underOrgLock(req, ctx, async (tx, a, teams) => {
    const current = pathTeam(req, teams);
    requireOrgOwner(a);
    if (req.body === undefined) throw invalid("Body must be a JSON object");
    const body = parse(PatchTeamBody, req.body);
    if (body.name === undefined && body.parent_team_id === undefined) throw invalid("Send name, parent_team_id or both");
    if (body.parent_team_id !== undefined) {
      const parent = bodyTeam(teams, body.parent_team_id);
      const plan = planMove(teams, current.id, parent?.id ?? null);
      if ("error" in plan) refuse(plan);
      await store.moveTeam(tx, a.orgId, current.id, parent?.id ?? null, plan.delta, plan.subtree);
    }
    return written(await store.renameTeam(tx, current.id, body.name ?? current.name));
  });
  return { team: serializeTeam(team) };
}

async function deleteTeam(req: FastifyRequest, reply: FastifyReply, ctx: AppContext) {
  await underOrgLock(req, ctx, async (tx, a, teams) => {
    const team = pathTeam(req, teams);
    requireOrgOwner(a);
    noBody(req.body);
    if (await store.teamHasContents(tx, team.id)) throw new ApiError("team_not_empty", "The team has child teams or events");
    await store.deleteTeam(tx, team.id).catch((err: unknown) => {
      if (pgCode(err) === FK_VIOLATION) throw new ApiError("team_not_empty", "The team has child teams or events");
      throw err;
    });
  });
  return reply.code(204).send();
}

async function listMembers(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const a = await memberAccess(req, ctx);
  const team = await store.findTeam(ctx.db, a.orgId, pathId(req, "teamId"));
  if (!team) throw notFound();
  const scope = `team-members:${team.id}`;
  const page = parsePage(req.query, scope);
  const rows = await store.listMembers(ctx.db, team.id, page.afterSeq, page.limit + 1);
  return toPage(rows, page, scope, (m) => serializeTeamMember(m, m.role));
}

async function addMember(req: FastifyRequest, reply: FastifyReply, ctx: AppContext) {
  const added = await underOrgLock(req, ctx, async (tx, a, teams) => {
    const team = pathTeam(req, teams);
    if (!managesTeam(a, team.id)) throw forbidden();
    const body = parse(AddTeamMemberBody, req.body);
    const target = await orgAccess(tx, a.orgId, idOf(body.user_id));
    if (!mayAddToTeam(a, target, team.id, teams)) throw forbidden("Only an org owner can add a user from outside your teams");
    if (target.teams.some((t) => t.teamId === team.id)) throw new ApiError("already_member", "The user is already in this team");
    await store.insertMember(tx, team, target.userId, body.role).catch((err: unknown) => {
      if (pgCode(err) === UNIQUE_VIOLATION) throw new ApiError("already_member", "The user is already in this team");
      if (pgCode(err) === FK_VIOLATION) throw notFound();
      throw err;
    });
    return { team, user: written(await store.findUser(tx, target.userId)), role: body.role };
  });
  return reply.code(201).send(serializeTeamMembership(added.team.id, added.user, added.role));
}

async function removeMember(req: FastifyRequest, reply: FastifyReply, ctx: AppContext) {
  await underOrgLock(req, ctx, async (tx, a, teams) => {
    const team = pathTeam(req, teams);
    if (!managesTeam(a, team.id)) throw forbidden();
    noBody(req.body);
    const target = await orgAccess(tx, a.orgId, pathId(req, "userId"));
    if (!target.teams.some((t) => t.teamId === team.id)) throw notFound();
    if (!mayRemoveFromTeam(a, target)) throw forbidden("Only an org owner can remove a user from their last team");
    await store.deleteMember(tx, team.id, target.userId);
  });
  return reply.code(204).send();
}

const OrgParams = Type.Object({ orgId: Type.String() });
const TeamParams = Type.Object({ orgId: Type.String(), teamId: Type.String() });
const MemberParams = Type.Object({ orgId: Type.String(), teamId: Type.String(), userId: Type.String() });
const PageQuery = Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1 })), cursor: Type.Optional(Type.String()) });
const tags = ["teams"];

export const routes: RouteDef[] = [
  {
    method: "POST",
    url: "/api/orgs/:orgId/teams",
    auth: "user",
    schema: { tags, summary: "Create a team (root: owner; child: owner or a lead of the parent or an ancestor)", params: OrgParams, body: CreateTeamBody },
    handler: createTeam,
  },
  {
    method: "GET",
    url: "/api/orgs/:orgId/teams",
    auth: "user",
    schema: { tags, summary: "The org's teams, oldest first", params: OrgParams, querystring: PageQuery },
    handler: listTeams,
  },
  {
    method: "PATCH",
    url: "/api/orgs/:orgId/teams/:teamId",
    auth: "user",
    schema: { tags, summary: "Rename or move a team (owner)", params: TeamParams, body: PatchTeamBody },
    handler: patchTeam,
  },
  {
    method: "DELETE",
    url: "/api/orgs/:orgId/teams/:teamId",
    auth: "user",
    schema: { tags, summary: "Delete a team with no child teams and no events (owner)", params: TeamParams },
    handler: deleteTeam,
  },
  {
    method: "GET",
    url: "/api/orgs/:orgId/teams/:teamId/members",
    auth: "user",
    schema: { tags, summary: "A team's members with their roles", params: TeamParams, querystring: PageQuery },
    handler: listMembers,
  },
  {
    method: "POST",
    url: "/api/orgs/:orgId/teams/:teamId/members",
    auth: "user",
    schema: { tags, summary: "Add an org member to a team as lead or member", params: TeamParams, body: AddTeamMemberBody },
    handler: addMember,
  },
  {
    method: "DELETE",
    url: "/api/orgs/:orgId/teams/:teamId/members/:userId",
    auth: "user",
    schema: { tags, summary: "Remove a user from a team", params: MemberParams },
    handler: removeMember,
  },
];
