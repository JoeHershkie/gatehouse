import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { many, one, type Queryable } from "../../shared/db.ts";
import { notFound } from "../../shared/errors.ts";
import { parsePage, toPage, type Page } from "../../shared/pagination.ts";
import { pathParams, type AppContext, type RouteDef } from "../../shared/route.ts";
import { serializeSeat, type SeatRow } from "../../shared/serialize.ts";

type SeatRowSeq = SeatRow & { seq: number };

function pathId(req: FastifyRequest, name: string): string {
  const value = pathParams(req)[name] ?? "";
  if (value === "" || value.includes("\u0000")) throw notFound();
  return value;
}

/** The seated ticket type of a published event, or undefined: an unseated type has no seat map (D3). */
export function findPublicSeatedType(db: Queryable, eventId: string, ticketTypeId: string): Promise<{ id: string } | undefined> {
  return one<{ id: string }>(
    db,
    `SELECT tt.id FROM ticket_types tt JOIN events e ON e.id = tt.event_id
      WHERE tt.id = $1 AND tt.event_id = $2 AND tt.seated AND e.status = 'published'`,
    [ticketTypeId, eventId],
  );
}

export function listSeats(db: Queryable, ticketTypeId: string, afterSeq: number, limit: number): Promise<SeatRowSeq[]> {
  return many<SeatRowSeq>(
    db,
    `SELECT id, id AS seq, ticket_type_id, label, status, order_id FROM seats
      WHERE ticket_type_id = $1 AND id > $2 ORDER BY id LIMIT $3`,
    [ticketTypeId, afterSeq, limit],
  );
}

export async function seatMap(db: Queryable, eventId: string, ticketTypeId: string, query: unknown): Promise<Page<ReturnType<typeof serializeSeat>>> {
  const tt = await findPublicSeatedType(db, eventId, ticketTypeId);
  if (!tt) throw notFound();
  const scope = `seats:${tt.id}`;
  const page = parsePage(query, scope);
  const rows = await listSeats(db, tt.id, page.afterSeq, page.limit + 1);
  return toPage(rows, page, scope, serializeSeat);
}

async function getSeatMap(req: FastifyRequest, _reply: FastifyReply, ctx: AppContext) {
  return seatMap(ctx.db, pathId(req, "eventId"), pathId(req, "ttId"), req.query);
}

const SeatParams = Type.Object({ eventId: Type.String(), ttId: Type.String() });
const PageQuery = Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1 })), cursor: Type.Optional(Type.String()) });

export const routes: RouteDef[] = [
  {
    method: "GET",
    url: "/api/events/:eventId/ticket-types/:ttId/seats",
    auth: "public",
    schema: {
      tags: ["seats"],
      summary: "Seat map of a seated ticket type of a published event, in creation order",
      params: SeatParams,
      querystring: PageQuery,
      security: [],
    },
    handler: getSeatMap,
  },
];
