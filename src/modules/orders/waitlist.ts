import { one, withTx, type Queryable } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { caller, type Handler } from "../../shared/route.ts";
import { pathId } from "./params.ts";
import { reclaimDueHolds } from "./expiry.ts";
import { lockTicketTypes } from "./inventory.ts";
import { noBody } from "../../shared/validate.ts";

const NOT_ON_WAITLIST = "You are not on this waitlist";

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
  noBody(req.body);
  const joined = await withTx(ctx.db, async (c): Promise<{ position: number | null } | ApiError> => {
    const state = await one<{ started: boolean; status: string }>(
      c,
      "SELECT (starts_at <= now()) AS started, status FROM events WHERE id = $1 FOR SHARE",
      [eventId],
    );
    if (!state || state.status !== "published") throw notFound();
    if (state.started) throw new ApiError("sales_closed", "The event has started");
    await reclaimDueHolds(c, [ttId], ctx.config.orderHoldSeconds);
    const tt = (await lockTicketTypes(c, [ttId])).get(ttId);
    if (!tt) throw notFound();
    if (tt.quantity - tt.reserved - tt.issued > 0) return new ApiError("not_sold_out", "Tickets of this type are still on sale");
    const inserted = await c.query(
      "INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [ttId, user.id],
    );
    if (inserted.rowCount !== 1) return new ApiError("already_on_waitlist", "You are already on this waitlist");
    return { position: await position(c, ttId, user.id) };
  });
  if (joined instanceof ApiError) throw joined;
  return reply.code(201).send(joined);
};

export const leaveWaitlist: Handler = async (req, reply, ctx) => {
  const user = caller(req);
  const { eventId, ttId } = params(req);
  await withTx(ctx.db, async (c) => {
    const res = await c.query(
      `DELETE FROM waitlist_entries w USING ticket_types tt
        WHERE w.ticket_type_id = tt.id AND tt.id = $1 AND tt.event_id = $2 AND w.user_id = $3`,
      [ttId, eventId, user.id],
    );
    if (res.rowCount !== 1) throw notFound(NOT_ON_WAITLIST);
    noBody(req.body);
  });
  return reply.code(204).send();
};

export const myWaitlistPosition: Handler = async (req, _reply, ctx) => {
  const user = caller(req);
  const { eventId, ttId } = params(req);
  const belongs = await one<{ id: string }>(
    ctx.db,
    `SELECT tt.id FROM ticket_types tt JOIN events e ON e.id = tt.event_id
      WHERE tt.id = $1 AND e.id = $2 AND e.status = 'published'`,
    [ttId, eventId],
  );
  if (!belongs) throw notFound(NOT_ON_WAITLIST);
  const pos = await position(ctx.db, ttId, user.id);
  if (pos === null) throw notFound(NOT_ON_WAITLIST);
  return { position: pos };
};
