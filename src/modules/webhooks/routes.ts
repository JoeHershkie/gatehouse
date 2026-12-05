import { Type } from "typebox";
import { isLead, orgAccess, requireOwnerOrLead, type OrgAccess } from "../../shared/access.ts";
import { many, one } from "../../shared/db.ts";
import { invalid, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext, type RouteDef } from "../../shared/route.ts";
import { serializeWebhook, serializeWebhookAttempt, type WebhookAttemptRow, type WebhookRow } from "../../shared/serialize.ts";
import { WEBHOOK_EVENT_TYPES, type WebhookEventType } from "../../shared/types.ts";
import { noBody, parse } from "../../shared/validate.ts";
import { newWebhookSecret } from "./signature.ts";
import { acceptableAtRegistration, checkTarget, MAX_URL_LENGTH, parseWebhookUrl, type Resolver } from "./target.ts";

const CreateWebhookBody = Type.Object({
  url: Type.String({ minLength: 1, maxLength: MAX_URL_LENGTH }),
  events: Type.Array(Type.Union(WEBHOOK_EVENT_TYPES.map((t) => Type.Literal(t))), { minItems: 1, maxItems: 50 }),
});

const OrgParams = Type.Object({ orgId: Type.String() });
const WebhookParams = Type.Object({ orgId: Type.String(), webhookId: Type.String() });
const PageQuery = Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1 })), cursor: Type.Optional(Type.String()) });
const tags = ["webhooks"];

const WEBHOOK_COLUMNS = "id, seq, org_id, url, event_types, created_at";

function managedWebhooksSql(a: OrgAccess, params: unknown[]): string {
  if (a.isOwner || !isLead(a)) return "TRUE";
  params.push(a.userId);
  return `lead_user_id = $${String(params.length)}`;
}

async function requireManagedWebhook(ctx: AppContext, a: OrgAccess, webhookId: string): Promise<void> {
  const params: unknown[] = [webhookId, a.orgId];
  const row = await one(ctx.db, `SELECT 1 FROM webhooks WHERE id = $1 AND org_id = $2 AND ${managedWebhooksSql(a, params)}`, params);
  if (!row) throw notFound();
  requireOwnerOrLead(a);
}

export function webhookRoutes(resolve: Resolver): RouteDef[] {
  return [
    {
      method: "POST",
      url: "/api/orgs/:orgId/webhooks",
      auth: "user",
      schema: {
        tags,
        summary: "Register a webhook (owner: org-wide; team lead: their own, for events they lead). The secret is returned only here.",
        params: OrgParams,
        body: CreateWebhookBody,
      },
      handler: async (req, reply, ctx) => {
        const { orgId = "" } = pathParams(req);
        const access = await orgAccess(ctx.db, orgId, caller(req).id);
        requireOwnerOrLead(access);
        const body = parse(CreateWebhookBody, req.body);
        const url = parseWebhookUrl(body.url);
        if (!url) throw invalid("url must be an absolute http or https URL with a valid host and no credentials");
        const target = await checkTarget(url, ctx.config.webhookAllowedHosts, resolve);
        if (!acceptableAtRegistration(target)) throw invalid("url is not allowed: the host is internal or resolves to a blocked address");
        const events: WebhookEventType[] = [...new Set(body.events)];
        const secret = newWebhookSecret();
        const row = await one<WebhookRow>(
          ctx.db,
          `INSERT INTO webhooks (id, org_id, url, event_types, secret, lead_user_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${WEBHOOK_COLUMNS}`,
          [newId(), orgId, body.url, events, secret, access.isOwner ? null : access.userId],
        );
        if (!row) throw new Error("webhook insert returned no row");
        return reply.code(201).send({ webhook: serializeWebhook(row), secret });
      },
    },
    {
      method: "GET",
      url: "/api/orgs/:orgId/webhooks",
      auth: "user",
      schema: { tags, summary: "List webhooks without secrets (owner: every webhook of the org; team lead: their own)", params: OrgParams, querystring: PageQuery },
      handler: async (req, _reply, ctx) => {
        const { orgId = "" } = pathParams(req);
        const access = await orgAccess(ctx.db, orgId, caller(req).id);
        requireOwnerOrLead(access);
        const scope = access.isOwner ? `webhooks:${orgId}` : `webhooks:${orgId}:${access.userId}`;
        const page = parsePage(req.query, scope);
        const params: unknown[] = [orgId, page.afterSeq, page.limit + 1];
        const rows = await many<WebhookRow & { seq: number }>(
          ctx.db,
          `SELECT ${WEBHOOK_COLUMNS} FROM webhooks WHERE org_id = $1 AND seq > $2 AND ${managedWebhooksSql(access, params)} ORDER BY seq LIMIT $3`,
          params,
        );
        return toPage(rows, page, scope, serializeWebhook);
      },
    },
    {
      method: "DELETE",
      url: "/api/orgs/:orgId/webhooks/:webhookId",
      auth: "user",
      schema: { tags, summary: "Delete a webhook (owner: any; team lead: their own); its pending deliveries are dropped", params: WebhookParams },
      handler: async (req, reply, ctx) => {
        const { orgId = "", webhookId = "" } = pathParams(req);
        const access = await orgAccess(ctx.db, orgId, caller(req).id);
        await requireManagedWebhook(ctx, access, webhookId);
        noBody(req.body);
        const params: unknown[] = [webhookId, orgId];
        const deleted = await ctx.db.query(`DELETE FROM webhooks WHERE id = $1 AND org_id = $2 AND ${managedWebhooksSql(access, params)}`, params);
        if (deleted.rowCount !== 1) throw notFound();
        return reply.code(204).send();
      },
    },
    {
      method: "GET",
      url: "/api/orgs/:orgId/webhooks/:webhookId/deliveries",
      auth: "user",
      schema: { tags, summary: "List delivery attempts for a webhook (owner: any; team lead: their own)", params: WebhookParams, querystring: PageQuery },
      handler: async (req, _reply, ctx) => {
        const { orgId = "", webhookId = "" } = pathParams(req);
        await requireManagedWebhook(ctx, await orgAccess(ctx.db, orgId, caller(req).id), webhookId);
        const scope = `webhook-deliveries:${webhookId}`;
        const page = parsePage(req.query, scope);
        const rows = await many<WebhookAttemptRow & { seq: number }>(
          ctx.db,
          `SELECT a.id, a.seq, d.event_id, d.type, a.attempt, a.status_code, a.created_at
             FROM webhook_attempts a JOIN webhook_deliveries d ON d.id = a.delivery_id
            WHERE a.webhook_id = $1 AND a.seq > $2 ORDER BY a.seq LIMIT $3`,
          [webhookId, page.afterSeq, page.limit + 1],
        );
        return toPage(rows, page, scope, serializeWebhookAttempt);
      },
    },
  ];
}
