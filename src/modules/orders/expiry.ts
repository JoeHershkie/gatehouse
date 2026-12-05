import { many, one, withTx, type Client, type Pool, type Queryable } from "../../shared/db.ts";
import type { Worker } from "../../shared/route.ts";
import { lockTicketTypes, releaseHolds } from "./inventory.ts";

export const SWEEP_INTERVAL_MS = 200;
const SWEEP_BATCH = 200;

export async function expireLockedOrders(db: Queryable, orderIds: readonly string[], holdSeconds: number): Promise<void> {
  if (orderIds.length === 0) return;
  const expired = await many<{ id: string }>(
    db,
    "UPDATE orders SET status = 'expired', updated_at = now() WHERE id = ANY($1::text[]) AND status = 'pending' RETURNING id",
    [orderIds],
  );
  await releaseHolds(
    db,
    expired.map((o) => o.id),
    holdSeconds,
  );
}

export interface DuePromo {
  eventId: string;
  code: string;
}

export async function lockDueOrders(db: Queryable, ticketTypeIds: readonly string[], promo: DuePromo | null = null): Promise<string[]> {
  const rows = await many<{ id: string }>(
    db,
    `SELECT o.id FROM orders o
      WHERE o.status = 'pending' AND o.expires_at <= now()
        AND (EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.ticket_type_id = ANY($1::text[]))
             OR (o.event_id = $2 AND o.promo_code = upper($3)))
      FOR NO KEY UPDATE OF o SKIP LOCKED`,
    [ticketTypeIds, promo?.eventId ?? null, promo?.code ?? null],
  );
  return rows.map((r) => r.id);
}

export async function reclaimDueHolds(
  c: Client,
  ticketTypeIds: readonly string[],
  holdSeconds: number,
  promo: DuePromo | null = null,
): Promise<void> {
  const due = await lockDueOrders(c, ticketTypeIds, promo);
  if (due.length === 0) return;
  const dueTypes = await many<{ ticket_type_id: string }>(
    c,
    "SELECT DISTINCT ticket_type_id FROM order_items WHERE order_id = ANY($1::text[])",
    [due],
  );
  await lockTicketTypes(c, [...ticketTypeIds, ...dueTypes.map((r) => r.ticket_type_id)]);
  await expireLockedOrders(c, due, holdSeconds);
}

export async function expireOrderIfDue(pool: Pool, orderId: string, holdSeconds: number): Promise<void> {
  await withTx(pool, async (c) => {
    const due = await one<{ id: string }>(
      c,
      "SELECT id FROM orders WHERE id = $1 AND status = 'pending' AND expires_at <= now() FOR NO KEY UPDATE",
      [orderId],
    );
    if (due) await expireLockedOrders(c, [due.id], holdSeconds);
  });
}

export async function sweepExpiredOnce(pool: Pool, holdSeconds: number): Promise<number> {
  return withTx(pool, async (c) => {
    const rows = await many<{ id: string }>(
      c,
      `SELECT id FROM orders WHERE status = 'pending' AND expires_at <= now()
        ORDER BY expires_at LIMIT $1 FOR NO KEY UPDATE SKIP LOCKED`,
      [SWEEP_BATCH],
    );
    await expireLockedOrders(
      c,
      rows.map((r) => r.id),
      holdSeconds,
    );
    return rows.length;
  });
}

export function expirySweeper(pool: Pool, holdSeconds: number): Worker {
  let stopped = false;
  let running: Promise<void> | null = null;
  const tick = async (): Promise<void> => {
    try {
      let swept = SWEEP_BATCH;
      while (!stopped && swept === SWEEP_BATCH) swept = await sweepExpiredOnce(pool, holdSeconds);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${JSON.stringify({ level: "error", msg: "order expiry sweep failed", error: message })}\n`);
    }
  };
  const timer = setInterval(() => {
    if (running) return;
    running = tick().finally(() => {
      running = null;
    });
  }, SWEEP_INTERVAL_MS);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (running) await running;
    },
  };
}
