import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { lockedOrgAccess, mayCreateEventInTeam, mayMoveEvent, orgAccess, seesEvent, type OrgAccess } from "../../shared/access.ts";
import { pgCode, withTx, type Client } from "../../shared/db.ts";
import { ApiError, forbidden, invalid, notFound } from "../../shared/errors.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext, type RouteDef } from "../../shared/route.ts";
import { serializeEvent, serializeTicketType, type EventRow, type TicketTypeRow } from "../../shared/serialize.ts";
import { noBody, parse } from "../../shared/validate.ts";
import { resolveEventTimes } from "./localtime.ts";
import {
  CreateEventBody,
  CreateTicketTypeBody,
  inventoryOf,
  PatchEventBody,
  PatchTicketTypeBody,
  parseUtcTimestamp,
  refuseSeatChange,
  requireSalesWindow,
} from "./schemas.ts";
import * as store from "./store.ts";
import { createSeats } from "../seats/hold.ts";
import { findTeam } from "../teams/store.ts";

const MAX_PER_ORDER_DEFAULT = 10;

function written<T>(row: T | undefined): T {
  if (row === undefined) throw new Error("write returned no row");
  return row;
}

const FK_VIOLATION = "23503";
const EDIT_FIELDS = ["title", "description", "timezone", "starts_at_local", "ends_at_local", "tax_rate_bps"] as const;

function idOf(value: string): string {
  if (value.includes("\u0000")) throw notFound();
  return value;
}

function pathId(req: FastifyRequest, name: string): string {
  return idOf(pathParams(req)[name] ?? "");
}

function patchBody(body: unknown): unknown {
  if (body === undefined) throw invalid("Body must be a JSON object");
  return body;
}

function refuseCancelled(event: EventRow): void {
  if (event.status === "cancelled") throw new ApiError("event_cancelled", "The event is cancelled");
}

function eventWithTicketTypes(event: EventRow, ticketTypes: TicketTypeRow[]) {
  return { event: serializeEvent(event), ticket_types: ticketTypes.map(serializeTicketType) };
}

function memberOrg(req: FastifyRequest, ctx: AppContext): Promise<OrgAccess> {
  return orgAccess(ctx.db, pathId(req, "orgId"), caller(req).id);
}

function visible<T extends EventRow>(a: OrgAccess, event: T | undefined): T {
  if (!event || !seesEvent(a, event.team_id)) throw notFound();
  return event;
}

async function memberEvent(req: FastifyRequest, ctx: AppContext): Promise<{ a: OrgAccess; event: store.EventRowSeq }> {
  const a = await memberOrg(req, ctx);
  return { a, event: visible(a, await store.findOrgEvent(ctx.db, a.orgId, pathId(req, "eventId"))) };
}

async function lockedAccess(tx: Client, first: OrgAccess): Promise<OrgAccess> {
  return lockedOrgAccess(tx, first.orgId, first.userId);
}

async function orgTeam(db: Client, orgId: string, teamId: string): Promise<string> {
  const team = await findTeam(db, orgId, idOf(teamId));
  if (!team) throw notFound("No such team in this org");
  return team.id;
}

function teamWriteFailed(err: unknown): never {
  if (pgCode(err) === FK_VIOLATION) throw notFound("No such team in this org");
  throw err;
}

async function createEvent(req: FastifyRequest, reply: FastifyReply, ctx: AppContext) {
  const first = await memberOrg(req, ctx);
  const body = parse(CreateEventBody, req.body);
  const times = resolveEventTimes(body.timezone, body.starts_at_local, body.ends_at_local);
  const fields = (teamId: string | null): store.EventFields => ({
    title: body.title,
    description: body.description ?? "",
    teamId,
    taxRateBps: body.tax_rate_bps ?? 0,
    times,
  });
  const teamId = body.team_id ?? null;
  const event =
    teamId === null
      ? await store.insertEvent(ctx.db, first.orgId, fields(null))
      : await withTx(ctx.db, async (tx) => {
          const a = await lockedAccess(tx, first);
          const team = await orgTeam(tx, a.orgId, teamId);
          if (!mayCreateEventInTeam(a, team)) throw forbidden("You can only create events in teams you cover");
          return store.insertEvent(tx, a.orgId, fields(team)).catch(teamWriteFailed);
        });
  return reply.code(201).send({ event: serializeEvent(written(event)) });
}

async function listOrgEvents(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const a = await memberOrg(req, ctx);
  const scope = `org-events:${a.orgId}`;
  const page = parsePage(req.query, scope);
  const rows = await store.listOrgEvents(ctx.db, a, page.afterSeq, page.limit + 1);
  return toPage(rows, page, scope, serializeEvent);
}

async function getOrgEvent(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const { event } = await memberEvent(req, ctx);
  return eventWithTicketTypes(event, await store.listTicketTypes(ctx.db, event.id));
}

async function patchEvent(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const { a: first, event: found } = await memberEvent(req, ctx);
  const body = parse(PatchEventBody, patchBody(req.body));
  const onlyMoves = body.team_id !== undefined && EDIT_FIELDS.every((k) => body[k] === undefined);
  const updated = await withTx(ctx.db, async (tx) => {
    const a = body.team_id === undefined ? first : await lockedAccess(tx, first);
    const event = visible(a, await store.findOrgEvent(tx, a.orgId, found.id, "FOR NO KEY UPDATE"));
    const times = resolveEventTimes(
      body.timezone ?? event.timezone,
      body.starts_at_local ?? event.starts_at_local,
      body.ends_at_local ?? event.ends_at_local,
    );
    let teamId = event.team_id;
    if (body.team_id !== undefined && body.team_id !== event.team_id) {
      teamId = body.team_id === null ? null : await orgTeam(tx, a.orgId, body.team_id);
      if (teamId !== event.team_id && !mayMoveEvent(a, event.team_id, teamId)) throw forbidden("Only an org owner, or a lead of both teams, can move an event");
    }
    if (!onlyMoves || teamId === event.team_id) refuseCancelled(event);
    const fields = {
      title: body.title ?? event.title,
      description: body.description ?? event.description,
      teamId,
      taxRateBps: body.tax_rate_bps ?? event.tax_rate_bps,
      times,
    };
    return written(await store.updateEvent(tx, event.id, fields).catch(teamWriteFailed));
  });
  return { event: serializeEvent(updated) };
}

async function publish(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const { a, event: found } = await memberEvent(req, ctx);
  noBody(req.body);
  const event = await withTx(ctx.db, async (tx) => {
    const current = visible(a, await store.findOrgEvent(tx, a.orgId, found.id, "FOR NO KEY UPDATE"));
    refuseCancelled(current);
    if (current.status === "published") return current;
    if (!(await store.hasTicketTypes(tx, current.id))) throw new ApiError("no_ticket_types", "Add a ticket type before publishing");
    return written(await store.publishEvent(tx, current.id));
  });
  return { event: serializeEvent(event) };
}

async function createTicketType(req: FastifyRequest, reply: FastifyReply, ctx: AppContext) {
  const { a, event: found } = await memberEvent(req, ctx);
  const body = parse(CreateTicketTypeBody, req.body);
  const inventory = inventoryOf(body);
  const salesStart = parseUtcTimestamp("sales_start", body.sales_start) ?? null;
  const salesEnd = parseUtcTimestamp("sales_end", body.sales_end) ?? null;
  requireSalesWindow(salesStart, salesEnd);
  const ticketType = await withTx(ctx.db, async (tx) => {
    const event = visible(a, await store.findOrgEvent(tx, a.orgId, found.id, "FOR SHARE"));
    refuseCancelled(event);
    const created = written(
      await store.insertTicketType(tx, event.id, {
        name: body.name,
        priceCents: body.price_cents,
        feeCents: body.fee_cents ?? 0,
        seated: inventory.seated,
        quantity: inventory.quantity,
        maxPerOrder: body.max_per_order ?? MAX_PER_ORDER_DEFAULT,
        salesStart,
        salesEnd,
      }),
    );
    if (inventory.seated) await createSeats(tx, created.id, inventory.seats);
    return created;
  });
  return reply.code(201).send({ ticket_type: serializeTicketType(ticketType) });
}

async function patchTicketType(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const { a, event: found } = await memberEvent(req, ctx);
  const ttId = pathId(req, "ttId");
  const existing = await store.findEventTicketType(ctx.db, found.id, ttId);
  if (!existing) throw notFound();
  const body = parse(PatchTicketTypeBody, patchBody(req.body));
  refuseSeatChange(existing.seated, body);
  const salesStart = parseUtcTimestamp("sales_start", body.sales_start);
  const salesEnd = parseUtcTimestamp("sales_end", body.sales_end);
  const ticketType = await withTx(ctx.db, async (tx) => {
    const event = visible(a, await store.findOrgEvent(tx, a.orgId, found.id, "FOR SHARE"));
    const current = await store.findEventTicketType(tx, found.id, ttId, "FOR NO KEY UPDATE");
    if (!current) throw notFound();
    const next: store.TicketTypeFields = {
      name: body.name ?? current.name,
      priceCents: body.price_cents ?? current.price_cents,
      feeCents: body.fee_cents ?? current.fee_cents,
      quantity: body.quantity ?? current.quantity,
      maxPerOrder: body.max_per_order ?? current.max_per_order,
      salesStart: salesStart === undefined ? current.sales_start : salesStart,
      salesEnd: salesEnd === undefined ? current.sales_end : salesEnd,
    };
    requireSalesWindow(next.salesStart, next.salesEnd);
    refuseCancelled(event);
    if (next.quantity < current.reserved + current.issued) {
      throw new ApiError("quantity_below_sold", "quantity cannot go below the tickets sold or held");
    }
    return written(await store.updateTicketType(tx, current.id, next));
  });
  return { ticket_type: serializeTicketType(ticketType) };
}

function orgFilter(query: unknown): string | null {
  const q = (typeof query === "object" && query !== null ? query : {}) as Record<string, unknown>;
  if (q.org === undefined) return null;
  if (typeof q.org !== "string") throw invalid("org must be a single slug");
  return q.org;
}

async function listPublicEvents(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const slug = orgFilter(req.query);
  const scope = slug === null ? "public-events" : `public-events:${slug}`;
  const page = parsePage(req.query, scope);
  if (slug?.includes("\u0000")) return { items: [], next_cursor: null };
  const rows = await store.listPublishedEvents(ctx.db, slug, page.afterSeq, page.limit + 1);
  return toPage(rows, page, scope, serializeEvent);
}

async function getPublicEvent(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  const eventId = pathId(req, "eventId");
  const event = await store.findPublishedEvent(ctx.db, eventId);
  if (!event) throw notFound();
  return eventWithTicketTypes(event, await store.listTicketTypes(ctx.db, event.id));
}

const OrgParams = Type.Object({ orgId: Type.String() });
const EventParams = Type.Object({ orgId: Type.String(), eventId: Type.String() });
const TicketTypeParams = Type.Object({ orgId: Type.String(), eventId: Type.String(), ttId: Type.String() });
const PageQuery = Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1 })), cursor: Type.Optional(Type.String()) });
const PublicListQuery = Type.Object({ ...PageQuery.properties, org: Type.Optional(Type.String()) });
const tags = ["events"];

export const routes: RouteDef[] = [
  {
    method: "POST",
    url: "/api/orgs/:orgId/events",
    auth: "user",
    schema: { tags, summary: "Create a draft event", params: OrgParams, body: CreateEventBody },
    handler: createEvent,
  },
  {
    method: "GET",
    url: "/api/orgs/:orgId/events",
    auth: "user",
    schema: { tags, summary: "List the org's events, all statuses", params: OrgParams, querystring: PageQuery },
    handler: listOrgEvents,
  },
  {
    method: "GET",
    url: "/api/orgs/:orgId/events/:eventId",
    auth: "user",
    schema: { tags, summary: "An org event with its ticket types, any status", params: EventParams },
    handler: getOrgEvent,
  },
  {
    method: "PATCH",
    url: "/api/orgs/:orgId/events/:eventId",
    auth: "user",
    schema: { tags, summary: "Edit an event (only the fields sent)", params: EventParams, body: PatchEventBody },
    handler: patchEvent,
  },
  {
    method: "POST",
    url: "/api/orgs/:orgId/events/:eventId/publish",
    auth: "user",
    schema: { tags, summary: "Publish an event", params: EventParams },
    handler: publish,
  },
  {
    method: "POST",
    url: "/api/orgs/:orgId/events/:eventId/ticket-types",
    auth: "user",
    schema: { tags, summary: "Add a ticket type", params: EventParams, body: CreateTicketTypeBody },
    handler: createTicketType,
  },
  {
    method: "PATCH",
    url: "/api/orgs/:orgId/events/:eventId/ticket-types/:ttId",
    auth: "user",
    schema: { tags, summary: "Edit a ticket type (only the fields sent)", params: TicketTypeParams, body: PatchTicketTypeBody },
    handler: patchTicketType,
  },
  {
    method: "GET",
    url: "/api/events",
    auth: "public",
    schema: { tags, summary: "Published events, optionally for one org slug", querystring: PublicListQuery, security: [] },
    handler: listPublicEvents,
  },
  {
    method: "GET",
    url: "/api/events/:eventId",
    auth: "public",
    schema: { tags, summary: "A published event with its ticket types", params: Type.Object({ eventId: Type.String() }), security: [] },
    handler: getPublicEvent,
  },
];
