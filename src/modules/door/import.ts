import { Type } from "typebox";
import { many, one, withTx, type Client } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { newId, newTicketCode } from "../../shared/ids.ts";
import { caller, pathParams, type RouteDef } from "../../shared/route.ts";
import type { EventStatus } from "../../shared/types.ts";
import { IMPORT_MAX_BYTES, parseImport, type ImportRow, type ImportRowError } from "./csv.ts";
import { staffEvent, type StaffEvent } from "./scope.ts";
import { drainingOnError, readUpload } from "./upload.ts";

interface TypeCounter {
  id: string;
  quantity: number;
  reserved: number;
  issued: number;
}

interface Placement {
  row: ImportRow;
  ticketTypeId: string;
}

function place(rows: ImportRow[], typeIdByName: Map<string, string>): { placed: Placement[]; errors: ImportRowError[] } {
  const placed: Placement[] = [];
  const errors: ImportRowError[] = [];
  for (const row of rows) {
    const ticketTypeId = typeIdByName.get(row.ticketType);
    if (ticketTypeId) placed.push({ row, ticketTypeId });
    else errors.push({ row: row.row, reason: "ticket_type is not a ticket type of this event" });
  }
  return { placed, errors };
}

async function issueCompTickets(tx: Client, event: StaffEvent, placed: Placement[]): Promise<void> {
  const locked = await one<{ status: EventStatus }>(tx, "SELECT status FROM events WHERE id = $1 AND org_id = $2 FOR SHARE", [event.id, event.orgId]);
  if (!locked) throw notFound();
  if (locked.status === "cancelled") throw new ApiError("event_cancelled", "The event is cancelled");
  const need = new Map<string, number>();
  for (const p of placed) need.set(p.ticketTypeId, (need.get(p.ticketTypeId) ?? 0) + 1);
  const ids = [...need.keys()].sort();
  const counters = await many<TypeCounter>(
    tx,
    "SELECT id, quantity, reserved, issued FROM ticket_types WHERE id = ANY($1::text[]) AND event_id = $2 ORDER BY id FOR NO KEY UPDATE",
    [ids, event.id],
  );
  if (counters.length !== ids.length) throw new ApiError("sold_out", "A ticket type of this import no longer exists");
  for (const c of counters) {
    if ((need.get(c.id) ?? 0) > c.quantity - c.reserved - c.issued) throw new ApiError("sold_out", "Not enough tickets remain for this import");
  }
  await tx.query(
    `INSERT INTO tickets (id, ticket_type_id, event_id, org_id, holder_email, holder_name, code, price_cents)
     SELECT t.id, t.ticket_type_id, $1, $2, t.email, t.name, t.code, 0
       FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) WITH ORDINALITY AS t(id, ticket_type_id, email, name, code, n)
      ORDER BY t.n`,
    [
      event.id,
      event.orgId,
      placed.map(() => newId()),
      placed.map((p) => p.ticketTypeId),
      placed.map((p) => p.row.email),
      placed.map((p) => p.row.name),
      placed.map(() => newTicketCode()),
    ],
  );
  await tx.query(
    `UPDATE ticket_types tt SET issued = tt.issued + n.count, updated_at = now()
       FROM unnest($1::text[], $2::int[]) AS n(id, count) WHERE tt.id = n.id`,
    [ids, ids.map((id) => need.get(id) ?? 0)],
  );
}

export const importRoute: RouteDef = {
  method: "POST",
  url: "/api/orgs/:orgId/events/:eventId/attendees/import",
  auth: "user",
  schema: {
    tags: ["attendees"],
    summary: "Import complimentary tickets from a CSV file (multipart field file; columns email,name,ticket_type)",
    consumes: ["multipart/form-data"],
    params: Type.Object({ orgId: Type.String(), eventId: Type.String() }),
  },
  handler: drainingOnError(async (req, _reply, ctx) => {
    const { orgId = "", eventId = "" } = pathParams(req);
    const event = await staffEvent(ctx.db, orgId, eventId, caller(req).id);
    const parsed = parseImport(await readUpload(req, IMPORT_MAX_BYTES));
    const types = await many<{ id: string; name: string }>(ctx.db, "SELECT id, name FROM ticket_types WHERE event_id = $1 ORDER BY seq", [event.id]);
    const typeIdByName = new Map<string, string>();
    for (const t of types) if (!typeIdByName.has(t.name)) typeIdByName.set(t.name, t.id);
    const { placed, errors } = place(parsed.rows, typeIdByName);
    if (event.status === "cancelled") throw new ApiError("event_cancelled", "The event is cancelled");
    if (placed.length > 0) await withTx(ctx.db, (tx) => issueCompTickets(tx, event, placed));
    const allErrors = [...parsed.errors, ...errors].sort((a, b) => a.row - b.row);
    return { imported: placed.length, errors: allErrors };
  }),
};
