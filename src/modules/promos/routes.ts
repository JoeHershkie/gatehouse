import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { orgAccess, requireVisibleEvent, type OrgAccess } from "../../shared/access.ts";
import { pgCode, pgConstraint, withTx } from "../../shared/db.ts";
import { ApiError, invalid, notFound } from "../../shared/errors.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext, type RouteDef } from "../../shared/route.ts";
import { serializePromoCode, type EventRow } from "../../shared/serialize.ts";
import { parse } from "../../shared/validate.ts";
import { parseUtcTimestamp } from "../events/schemas.ts";
import { CreatePromoBody, editableOnly, PatchPromoBody, requirePercentRange, requireWindow, uniqueIds } from "./schemas.ts";
import * as store from "./store.ts";

const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";

function pathId(req: FastifyRequest, name: string): string {
  const value = pathParams(req)[name] ?? "";
  if (value.includes("\u0000")) throw notFound();
  return value;
}

function written<T>(row: T | undefined): T {
  if (row === undefined) throw new Error("write returned no row");
  return row;
}

function refuseCancelled(event: EventRow): void {
  if (event.status === "cancelled") throw new ApiError("event_cancelled", "The event is cancelled");
}

const promoTaken = (): ApiError => new ApiError("promo_code_taken", "This event already has a promo code with this code");
const belowUsed = (): ApiError => new ApiError("max_redemptions_below_used", "max_redemptions cannot go below the current redemptions");

async function memberEvent(req: FastifyRequest, ctx: AppContext): Promise<{ a: OrgAccess; event: EventRow }> {
  const a = await orgAccess(ctx.db, pathId(req, "orgId"), caller(req).id);
  return { a, event: await requireVisibleEvent(ctx.db, a, pathId(req, "eventId")) };
}

async function createPromo(req: FastifyRequest, reply: FastifyReply, ctx: AppContext) {
  const { a, event: found } = await memberEvent(req, ctx);
  const body = parse(CreatePromoBody, req.body);
  requirePercentRange(body);
  const startsAt = parseUtcTimestamp("starts_at", body.starts_at) ?? null;
  const endsAt = parseUtcTimestamp("ends_at", body.ends_at) ?? null;
  requireWindow(startsAt, endsAt);
  const ticketTypeIds = uniqueIds(body.ticket_type_ids);
  const promo = await withTx(ctx.db, async (tx) => {
    const event = await requireVisibleEvent(tx, a, found.id, "FOR SHARE");
    const known = await store.eventTicketTypeIds(tx, event.id, ticketTypeIds);
    if (ticketTypeIds.some((id) => !known.has(id))) throw invalid("ticket_type_ids: not a ticket type of this event");
    refuseCancelled(event);
    const fields: store.NewPromo = {
      code: body.code.toUpperCase(),
      discountType: body.discount_type,
      discountValue: body.discount_value,
      maxRedemptions: body.max_redemptions ?? null,
      ticketTypeIds,
      startsAt,
      endsAt,
      active: body.active ?? true,
    };
    return written(
      await store.insertPromo(tx, event.id, event.org_id, fields).catch((err: unknown) => {
        if (pgCode(err) === UNIQUE_VIOLATION && pgConstraint(err) === "promo_codes_event_code") throw promoTaken();
        throw err;
      }),
    );
  });
  return reply.code(201).send({ promo_code: serializePromoCode(promo) });
}

async function listPromos(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const { event } = await memberEvent(req, ctx);
  const scope = `promo-codes:${event.id}`;
  const page = parsePage(req.query, scope);
  const rows = await store.listPromos(ctx.db, event.id, page.afterSeq, page.limit + 1);
  return toPage(rows, page, scope, serializePromoCode);
}

async function patchPromo(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const { a, event: found } = await memberEvent(req, ctx);
  const promoId = pathId(req, "promoId");
  if (!(await store.findPromo(ctx.db, found.id, promoId))) throw notFound();
  if (req.body === undefined) throw invalid("Body must be a JSON object with max_redemptions, ends_at or active");
  editableOnly(req.body);
  const body = parse(PatchPromoBody, req.body);
  const endsAt = parseUtcTimestamp("ends_at", body.ends_at);
  const promo = await withTx(ctx.db, async (tx) => {
    const event = await requireVisibleEvent(tx, a, found.id, "FOR SHARE");
    const current = await store.findPromo(tx, event.id, promoId, "FOR NO KEY UPDATE");
    if (!current) throw notFound();
    const next: store.PromoEdit = {
      maxRedemptions: body.max_redemptions === undefined ? current.max_redemptions : body.max_redemptions,
      endsAt: endsAt === undefined ? current.ends_at : endsAt,
      active: body.active ?? current.active,
    };
    requireWindow(current.starts_at, next.endsAt);
    refuseCancelled(event);
    if (next.maxRedemptions !== null && next.maxRedemptions < current.redeemed) throw belowUsed();
    return written(
      await store.updatePromo(tx, current.id, next).catch((err: unknown) => {
        if (pgCode(err) === CHECK_VIOLATION && pgConstraint(err) === "promo_codes_redeemed_within_max") throw belowUsed();
        throw err;
      }),
    );
  });
  return { promo_code: serializePromoCode(promo) };
}

const EventParams = Type.Object({ orgId: Type.String(), eventId: Type.String() });
const PromoParams = Type.Object({ orgId: Type.String(), eventId: Type.String(), promoId: Type.String() });
const PageQuery = Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1 })), cursor: Type.Optional(Type.String()) });
const tags = ["promo codes"];

export const routes: RouteDef[] = [
  {
    method: "POST",
    url: "/api/orgs/:orgId/events/:eventId/promo-codes",
    auth: "user",
    schema: { tags, summary: "Create a promo code for an event", params: EventParams, body: CreatePromoBody },
    handler: createPromo,
  },
  {
    method: "GET",
    url: "/api/orgs/:orgId/events/:eventId/promo-codes",
    auth: "user",
    schema: { tags, summary: "The event's promo codes, oldest first", params: EventParams, querystring: PageQuery },
    handler: listPromos,
  },
  {
    method: "PATCH",
    url: "/api/orgs/:orgId/events/:eventId/promo-codes/:promoId",
    auth: "user",
    schema: { tags, summary: "Change max_redemptions, ends_at or active (only those)", params: PromoParams, body: PatchPromoBody },
    handler: patchPromo,
  },
];
