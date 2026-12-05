import { buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { many, one, type Pool, type Queryable } from "../../../src/shared/db.ts";
import { newId } from "../../../src/shared/ids.ts";
import type { EventRow, TicketTypeRow, UserRow } from "../../../src/shared/serialize.ts";
import { createSeats } from "../../../src/modules/seats/hold.ts";

export interface SeatedShop {
  buyer: UserRow;
  orgId: string;
  event: EventRow;
  tt: TicketTypeRow;
}

export async function seatedShop(db: Pool, labels: readonly string[], status: EventRow["status"] = "published"): Promise<SeatedShop> {
  const buyer = await buildUser(db);
  const org = await buildOrg(db, buyer);
  const event = await buildEvent(db, org.id, { status });
  const plain = await buildTicketType(db, event.id, { quantity: labels.length });
  const tt = await one<TicketTypeRow>(db, "UPDATE ticket_types SET seated = true WHERE id = $1 RETURNING *", [plain.id]);
  if (!tt) throw new Error("seated ticket type missing");
  await createSeats(db, tt.id, labels);
  return { buyer, orgId: org.id, event, tt };
}

export async function pendingOrder(db: Queryable, s: SeatedShop): Promise<string> {
  const id = newId();
  await db.query(
    `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, subtotal_cents, expires_at)
     VALUES ($1, $2, $3, $4, 'pending', 0, 0, now() + interval '10 minutes')`,
    [id, s.buyer.id, s.event.id, s.orgId],
  );
  return id;
}

export async function seatStates(db: Queryable, ttId: string): Promise<{ label: string; status: string; order_id: string | null }[]> {
  return many(db, "SELECT label, status, order_id FROM seats WHERE ticket_type_id = $1 ORDER BY id", [ttId]);
}

export async function lockType(db: Queryable, ttId: string): Promise<void> {
  await db.query("SELECT id FROM ticket_types WHERE id = $1 FOR NO KEY UPDATE", [ttId]);
}
