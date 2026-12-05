import { Type } from "typebox";
import { requireMember, requireOwner } from "../../shared/access.ts";
import { many, one } from "../../shared/db.ts";
import { invalid, notFound } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext, type RouteDef } from "../../shared/route.ts";
import { serializeWebhook, serializeWebhookAttempt, type WebhookAttemptRow, type WebhookRow } from "../../shared/serialize.ts";
import { WEBHOOK_EVENT_TYPES, type WebhookEventType } from "../../shared/types.ts";
import { parse } from "../../shared/validate.ts";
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

async function ownedWebhook(ctx: AppContext, orgId: string, webhookId: string): Promise<WebhookRow & { seq: number }> {
  const row = await one<WebhookRow & { seq: number }>(ctx.db, `SELECT ${WEBHOOK_COLUMNS} FROM webhooks WHERE id = $1 AND org_id = $2`, [
    webhookId,
    orgId,
  ]);
  if (!row) throw notFound();
  return row;
}

export function webhookRoutes(resolve: Resolver): RouteDef[] {
  return [
    {
      method: "POST",
      url: "/api/orgs/:orgId/webhooks",
      auth: "user",
      schema: { tags, summary: "Register a webhook (owner). The secret is returned only here.", params: OrgParams, body: CreateWebhookBody },
      handler: async (req, reply, ctx) => {
        const { orgId = "" } = pathParams(req);
        requireOwner(await requireMember(ctx.db, orgId, caller(req).id));
        const body = parse(CreateWebhookBody, req.body);
        const url = parseWebhookUrl(body.url);
        if (!url) throw invalid("url must be an absolute http or https URL without credentials");
        const target = await checkTarget(url, ctx.config.webhookAllowedHosts, resolve);
        if (!acceptableAtRegistration(target)) throw invalid("url is not allowed: the host is internal or resolves to a blocked address");
        const events: WebhookEventType[] = [...new Set(body.events)];
        const secret = newWebhookSecret();
        const row = await one<WebhookRow>(
          ctx.db,
          `INSERT INTO webhooks (id, org_id, url, event_types, secret) VALUES ($1, $2, $3, $4, $5) RETURNING ${WEBHOOK_COLUMNS}`,
          [newId(), orgId, body.url, events, secret],
        );
        if (!row) throw new Error("webhook insert returned no row");
        return reply.code(201).send({ webhook: serializeWebhook(row), secret });
      },
    },
    {
      method: "GET",
      url: "/api/orgs/:orgId/webhooks",
      auth: "user",
      schema: { tags, summary: "List the org's webhooks (owner), without secrets", params: OrgParams, querystring: PageQuery },
      handler: async (req, _reply, ctx) => {
        const { orgId = "" } = pathParams(req);
        requireOwner(await requireMember(ctx.db, orgId, caller(req).id));
        const scope = `webhooks:${orgId}`;
        const page = parsePage(req.query, scope);
        const rows = await many<WebhookRow & { seq: number }>(
          ctx.db,
          `SELECT ${WEBHOOK_COLUMNS} FROM webhooks WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
          [orgId, page.afterSeq, page.limit + 1],
        );
        return toPage(rows, page, scope, serializeWebhook);
      },
    },
    {
      method: "DELETE",
      url: "/api/orgs/:orgId/webhooks/:webhookId",
      auth: "user",
      schema: { tags, summary: "Delete a webhook (owner); its pending deliveries are dropped", params: WebhookParams },
      handler: async (req, reply, ctx) => {
        const { orgId = "", webhookId = "" } = pathParams(req);
        const role = await requireMember(ctx.db, orgId, caller(req).id);
        await ownedWebhook(ctx, orgId, webhookId);
        requireOwner(role);
        const deleted = await ctx.db.query("DELETE FROM webhooks WHERE id = $1 AND org_id = $2", [webhookId, orgId]);
        if (deleted.rowCount !== 1) throw notFound();
        return reply.code(204).send();
      },
    },
    {
      method: "GET",
      url: "/api/orgs/:orgId/webhooks/:webhookId/deliveries",
      auth: "user",
      schema: { tags, summary: "List delivery attempts for a webhook (owner)", params: WebhookParams, querystring: PageQuery },
      handler: async (req, _reply, ctx) => {
        const { orgId = "", webhookId = "" } = pathParams(req);
        const role = await requireMember(ctx.db, orgId, caller(req).id);
        await ownedWebhook(ctx, orgId, webhookId);
        requireOwner(role);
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
