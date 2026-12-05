import { Type } from "typebox";
import { many } from "../../shared/db.ts";
import { caller, pathParams, type RouteDef } from "../../shared/route.ts";
import { iso } from "../../shared/time.ts";
import type { TicketStatus } from "../../shared/types.ts";
import { exportCsv } from "./csv.ts";
import { staffEvent } from "./scope.ts";

interface ExportRow {
  id: string;
  holder_email: string;
  holder_name: string;
  ticket_type: string;
  seat: string | null;
  status: TicketStatus;
  checked_in_at: Date | null;
}

export const exportRoute: RouteDef = {
  method: "GET",
  url: "/api/orgs/:orgId/events/:eventId/attendees.csv",
  auth: "user",
  schema: {
    tags: ["attendees"],
    summary: "Every ticket of the event in every status as CSV (owner or staff); cells are quoted and formula-safe",
    produces: ["text/csv"],
    params: Type.Object({ orgId: Type.String(), eventId: Type.String() }),
  },
  handler: async (req, reply, ctx) => {
    const { orgId = "", eventId = "" } = pathParams(req);
    const event = await staffEvent(ctx.db, orgId, eventId, caller(req).id);
    const rows = await many<ExportRow>(
      ctx.db,
      `SELECT t.id, t.holder_email, t.holder_name, tt.name AS ticket_type, t.seat, t.status, t.checked_in_at
         FROM tickets t JOIN ticket_types tt ON tt.id = t.ticket_type_id
        WHERE t.event_id = $1 AND t.org_id = $2
        ORDER BY t.seq`,
      [event.id, event.orgId],
    );
    const body = exportCsv(
      rows.map((r) => ({
        ticket_id: r.id,
        email: r.holder_email,
        name: r.holder_name,
        ticket_type: r.ticket_type,
        seat: r.seat ?? "",
        status: r.status,
        checked_in_at: iso(r.checked_in_at) ?? "",
      })),
    );
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", 'attachment; filename="attendees.csv"')
      .header("x-content-type-options", "nosniff")
      .send(body);
  },
};
