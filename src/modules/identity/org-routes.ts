import { many, one, pgCode, withTx } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type RouteDef } from "../../shared/route.ts";
import { serializeOrg, type OrgRow } from "../../shared/serialize.ts";
import type { Role } from "../../shared/types.ts";
import { parse } from "../../shared/validate.ts";
import { CreateOrgBody, OrgParams, PageQuery } from "./schemas.ts";

export const orgRoutes: RouteDef[] = [
  {
    method: "POST",
    url: "/api/orgs",
    auth: "user",
    schema: { tags: ["orgs"], summary: "Create an org; the caller becomes its owner", body: CreateOrgBody },
    handler: async (req, reply, ctx) => {
      const me = caller(req);
      const body = parse(CreateOrgBody, req.body);
      try {
        const org = await withTx(ctx.db, async (tx) => {
          const row = await one<OrgRow>(tx, "INSERT INTO orgs (id, name, slug) VALUES ($1, $2, $3) RETURNING id, name, slug, created_at", [
            newId(),
            body.name,
            body.slug,
          ]);
          if (!row) throw new Error("org insert returned no row");
          await tx.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')", [row.id, me.id]);
          return row;
        });
        reply.code(201);
        return { org: serializeOrg(org) };
      } catch (err) {
        if (pgCode(err) === "23505") throw new ApiError("slug_taken", "This slug is already in use");
        throw err;
      }
    },
  },
  {
    method: "GET",
    url: "/api/orgs",
    auth: "user",
    schema: { tags: ["orgs"], summary: "Orgs the caller belongs to, with the caller's role", querystring: PageQuery },
    handler: async (req, _reply, ctx) => {
      const me = caller(req);
      const scope = `orgs:${me.id}`;
      const page = parsePage(req.query, scope);
      const rows = await many<OrgRow & { role: Role; seq: number }>(
        ctx.db,
        `SELECT o.id, o.name, o.slug, o.created_at, m.role, m.seq
           FROM memberships m JOIN orgs o ON o.id = m.org_id
          WHERE m.user_id = $1 AND m.seq > $2
          ORDER BY m.seq LIMIT $3`,
        [me.id, page.afterSeq, page.limit + 1],
      );
      return toPage(rows, page, scope, (r) => ({ ...serializeOrg(r), role: r.role }));
    },
  },
  {
    method: "GET",
    url: "/api/orgs/:orgId",
    auth: "user",
    schema: { tags: ["orgs"], summary: "One org (members only)", params: OrgParams },
    handler: async (req, _reply, ctx) => {
      const me = caller(req);
      const { orgId = "" } = pathParams(req);
      const org = await one<OrgRow>(
        ctx.db,
        `SELECT o.id, o.name, o.slug, o.created_at FROM orgs o
           JOIN memberships m ON m.org_id = o.id AND m.user_id = $2
          WHERE o.id = $1`,
        [orgId, me.id],
      );
      if (!org) throw notFound();
      return { org: serializeOrg(org) };
    },
  },
];
