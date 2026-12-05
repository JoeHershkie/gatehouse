import type { FastifyRequest } from "fastify";
import { one, withTx, type Client, type Queryable } from "../../shared/db.ts";
import { notFound } from "../../shared/errors.ts";
import { newTicketCode } from "../../shared/ids.ts";
import { enqueueWebhookEvent } from "../../shared/outbox.ts";
import { caller, pathParams, type Handler } from "../../shared/route.ts";
import { serializeTicket, serializeTicketNoCode, serializeTransfer, type TicketRow } from "../../shared/serialize.ts";
import type { TicketStatus } from "../../shared/types.ts";
import { MAX_TRANSFERS, parseRecipient, refusalError, transferRefusal } from "./rules.ts";

type HeldTicket = TicketRow & { org_id: string };
type Transferred = HeldTicket & { from_email: string };

const ATTEMPTS = 3;

function ticketId(req: FastifyRequest): string {
  const value = pathParams(req).ticketId ?? "";
  if (value === "" || value.includes("\u0000")) throw notFound();
  return value;
}

function heldTicket(db: Queryable, id: string, callerEmail: string): Promise<HeldTicket | undefined> {
  return one<HeldTicket>(db, "SELECT * FROM tickets WHERE id = $1 AND lower(holder_email) = lower($2)", [id, callerEmail]);
}

function transferIfAllowed(tx: Client, id: string, callerEmail: string, toEmail: string): Promise<Transferred | undefined> {
  return one<Transferred>(
    tx,
    `UPDATE tickets t SET holder_email = $3, code = $4, transfer_count = t.transfer_count + 1,
            holder_name = coalesce((SELECT u.name FROM users u WHERE u.email_lower = lower($3)), '')
       FROM events e
      WHERE t.id = $1 AND lower(t.holder_email) = lower($2) AND t.status = 'valid' AND t.transfer_count < $5
        AND e.id = t.event_id AND e.status = 'published' AND e.starts_at > now()
     RETURNING old.holder_email AS from_email, new.*`,
    [id, callerEmail, toEmail, newTicketCode(), MAX_TRANSFERS],
  );
}

async function whyRefused(tx: Client, id: string, callerEmail: string) {
  const state = await one<{ status: TicketStatus; transfer_count: number; event_open: boolean }>(
    tx,
    `SELECT t.status, t.transfer_count, (e.status = 'published' AND e.starts_at > now()) AS event_open
       FROM tickets t JOIN events e ON e.id = t.event_id
      WHERE t.id = $1 AND lower(t.holder_email) = lower($2)`,
    [id, callerEmail],
  );
  if (!state) throw notFound();
  return transferRefusal({ status: state.status, transferCount: state.transfer_count, eventOpen: state.event_open });
}

async function transfer(tx: Client, id: string, callerEmail: string, toEmail: string): Promise<Transferred> {
  for (let attempt = 1; ; attempt++) {
    const row = await transferIfAllowed(tx, id, callerEmail, toEmail);
    if (row) return row;
    const refusal = await whyRefused(tx, id, callerEmail);
    if (refusal) throw refusalError(refusal);
    if (attempt >= ATTEMPTS) throw new Error(`ticket ${id} stayed transferable but its conditional update matched no row`);
  }
}

export const getTicket: Handler = async (req, _reply, ctx) => {
  const ticket = await heldTicket(ctx.db, ticketId(req), caller(req).email);
  if (!ticket) throw notFound();
  return { ticket: serializeTicket(ticket) };
};

export const transferTicket: Handler = async (req, _reply, ctx) => {
  const id = ticketId(req);
  const user = caller(req);
  const current = await heldTicket(ctx.db, id, user.email);
  if (!current) throw notFound();
  const toEmail = parseRecipient(req.body, current.holder_email);
  const moved = await withTx(ctx.db, async (tx) => {
    const row = await transfer(tx, id, user.email, toEmail);
    await enqueueWebhookEvent(tx, row.org_id, "ticket.transferred", serializeTransfer(row, row.from_email, row.holder_email), row.event_id);
    return row;
  });
  return { ticket: serializeTicketNoCode(moved) };
};
