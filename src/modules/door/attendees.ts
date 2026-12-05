import { createHash } from "node:crypto";
import { Type } from "typebox";
import { many } from "../../shared/db.ts";
import { invalid } from "../../shared/errors.ts";
import { parsePage, toPage } from "../../shared/pagination.ts";
import { caller, pathParams, type RouteDef } from "../../shared/route.ts";
import { serializeTicketNoCode, type TicketRow } from "../../shared/serialize.ts";
import { staffEvent } from "./scope.ts";

const MAX_QUERY_LENGTH = 254;

export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function searchTerm(query: unknown): string {
  const q = (typeof query === "object" && query !== null ? (query as Record<string, unknown>) : {}).q;
  if (q === undefined) return "";
  if (typeof q !== "string") throw invalid("q must be a single string");
  if (q.length > MAX_QUERY_LENGTH) throw invalid(`q must be at most ${MAX_QUERY_LENGTH} characters`);
  return q;
}

const listScope = (eventId: string, q: string) => `door-attendees:${eventId}:${createHash("sha256").update(q).digest("base64url").slice(0, 16)}`;

export const attendeesRoute: RouteDef = {
  method: "GET",
  url: "/api/orgs/:orgId/events/:eventId/attendees",
  auth: "user",
  schema: {
    tags: ["attendees"],
    summary: "Tickets of the event with holder and status (owner or staff), oldest first; ?q= searches holder name or email",
    params: Type.Object({ orgId: Type.String(), eventId: Type.String() }),
    querystring: Type.Object({ q: Type.Optional(Type.String()), limit: Type.Optional(Type.Integer()), cursor: Type.Optional(Type.String()) }),
  },
  handler: async (req, _reply, ctx) => {
    const { orgId = "", eventId = "" } = pathParams(req);
    const event = await staffEvent(ctx.db, orgId, eventId, caller(req).id);
    const q = searchTerm(req.query);
    const scope = listScope(event.id, q);
    const page = parsePage(req.query, scope);
    const rows = await many<TicketRow & { seq: number }>(
      ctx.db,
      `SELECT id, seq, order_id, ticket_type_id, event_id, holder_email, holder_name, code, status, seat, price_cents, price_paid_cents,
              fee_cents, tax_cents, refunded_cents, transfer_count, checked_in_at, created_at
         FROM tickets
        WHERE event_id = $1 AND org_id = $2 AND seq > $3
          AND ($4 = '' OR holder_name ILIKE $5 ESCAPE '\\' OR holder_email ILIKE $5 ESCAPE '\\')
        ORDER BY seq
        LIMIT $6`,
      [event.id, event.orgId, page.afterSeq, q, likePattern(q), page.limit + 1],
    );
    return toPage(rows, page, scope, serializeTicketNoCode);
  },
};
