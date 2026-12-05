import { Type } from "typebox";
import { one, withTx, type Client } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, pathParams, type RouteDef } from "../../shared/route.ts";
import { serializeTicket, serializeTicketNoCode, type TicketRow } from "../../shared/serialize.ts";
import type { TicketStatus } from "../../shared/types.ts";
import { parse } from "../../shared/validate.ts";
import { staffEvent } from "./scope.ts";

const CheckInBody = Type.Object({ code: Type.String({ minLength: 1 }) });
const MAX_CODE_LENGTH = 512;

async function admit(tx: Client, orgId: string, eventId: string, code: string): Promise<TicketRow> {
  if (code.length > MAX_CODE_LENGTH || code.includes("\u0000")) throw notFound("No ticket with this code for this event");
  const admitted = await one<TicketRow>(
    tx,
    `UPDATE tickets SET status = 'checked_in', checked_in_at = now()
      WHERE code = $1 AND event_id = $2 AND org_id = $3 AND status = 'valid'
      RETURNING *`,
    [code, eventId, orgId],
  );
  if (admitted) return admitted;
  const existing = await one<{ status: TicketStatus }>(tx, "SELECT status FROM tickets WHERE code = $1 AND event_id = $2 AND org_id = $3", [
    code,
    eventId,
    orgId,
  ]);
  if (!existing) throw notFound("No ticket with this code for this event");
  if (existing.status === "void") throw new ApiError("ticket_void", "This ticket is void");
  throw new ApiError("already_checked_in", "This ticket is already checked in");
}

export const checkInRoute: RouteDef = {
  method: "POST",
  url: "/api/orgs/:orgId/events/:eventId/check-in",
  auth: "user",
  schema: {
    tags: ["check-in"],
    summary: "Check in a ticket by its code (owner or staff); exactly one concurrent check-in succeeds",
    params: Type.Object({ orgId: Type.String(), eventId: Type.String() }),
    body: CheckInBody,
  },
  handler: async (req, _reply, ctx) => {
    const { orgId = "", eventId = "" } = pathParams(req);
    const event = await staffEvent(ctx.db, orgId, eventId, caller(req).id);
    const { code } = parse(CheckInBody, req.body);
    const ticket = await withTx(ctx.db, async (tx) => {
      const row = await admit(tx, event.orgId, event.id, code);
      await enqueueWebhookEvent(tx, event.orgId, "ticket.checked_in", { ticket: serializeTicketNoCode(row) }, event.id);
      return row;
    });
    return { ticket: serializeTicket(ticket) };
  },
};
