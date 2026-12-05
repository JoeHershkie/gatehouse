import { one, withTx, type Queryable } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { caller, type Handler } from "../../shared/route.ts";
import { pathId } from "./params.ts";
import { lockTicketTypes } from "./inventory.ts";

function params(req: Parameters<Handler>[0]): { eventId: string; ttId: string } {
  return { eventId: pathId(req, "eventId"), ttId: pathId(req, "ttId") };
}

async function position(db: Queryable, ttId: string, userId: string): Promise<number | null> {
  const row = await one<{ position: number }>(
    db,
    `SELECT count(*)::int AS position FROM waitlist_entries w
      WHERE w.ticket_type_id = $1
        AND w.seq <= (SELECT seq FROM waitlist_entries WHERE ticket_type_id = $1 AND user_id = $2)`,
    [ttId, userId],
  );
  return row && row.position > 0 ? row.position : null;
}

export const joinWaitlist: Handler = async (req, reply, ctx) => {
  const user = caller(req);
  const { eventId, ttId } = params(req);
  const found = await one<{ id: string }>(
    ctx.db,
    `SELECT tt.id FROM ticket_types tt JOIN events e ON e.id = tt.event_id
      WHERE tt.id = $1 AND e.id = $2 AND e.status = 'published'`,
    [ttId, eventId],
  );
  if (!found) throw notFound();
  const pos = await withTx(ctx.db, async (c) => {
    const state = await one<{ started: boolean; status: string }>(
      c,
      "SELECT (starts_at <= now()) AS started, status FROM events WHERE id = $1 FOR SHARE",
      [eventId],
    );
    if (!state || state.status !== "published") throw notFound();
    if (state.started) throw new ApiError("sales_closed", "The event has started");
    const tt = (await lockTicketTypes(c, [ttId])).get(ttId);
    if (!tt) throw notFound();
    if (tt.quantity - tt.reserved - tt.issued > 0) throw new ApiError("not_sold_out", "Tickets of this type are still on sale");
    const inserted = await c.query(
      "INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [ttId, user.id],
    );
    if (inserted.rowCount !== 1) throw new ApiError("already_on_waitlist", "You are already on this waitlist");
    return position(c, ttId, user.id);
  });
  return reply.code(201).send({ position: pos });
};

export const leaveWaitlist: Handler = async (req, reply, ctx) => {
  const user = caller(req);
  const { eventId, ttId } = params(req);
  const res = await ctx.db.query(
    `DELETE FROM waitlist_entries w USING ticket_types tt
      WHERE w.ticket_type_id = tt.id AND tt.id = $1 AND tt.event_id = $2 AND w.user_id = $3`,
    [ttId, eventId, user.id],
  );
  if (res.rowCount !== 1) throw notFound("You are not on this waitlist");
  return reply.code(204).send();
};

export const myWaitlistPosition: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  const { eventId, ttId } = params(req);
  const belongs = await one<{ id: string }>(ctx.db, "SELECT id FROM ticket_types WHERE id = $1 AND event_id = $2", [ttId, eventId]);
  if (!belongs) throw notFound();
  const pos = await position(ctx.db, ttId, user.id);
  if (pos === null) throw notFound("You are not on this waitlist");
  return { position: pos };
};
