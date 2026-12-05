import { requireMember } from "../../shared/access.ts";
import { one, type Queryable } from "../../shared/db.ts";
import { notFound } from "../../shared/errors.ts";
import type { EventStatus } from "../../shared/types.ts";

export interface StaffEvent {
  id: string;
  orgId: string;
  status: EventStatus;
}

export async function staffEvent(db: Queryable, orgId: string, eventId: string, userId: string): Promise<StaffEvent> {
  await requireMember(db, orgId, userId);
  const row = await one<{ id: string; org_id: string; status: EventStatus }>(
    db,
    "SELECT id, org_id, status FROM events WHERE id = $1 AND org_id = $2",
    [eventId, orgId],
  );
  if (!row) throw notFound();
  return { id: row.id, orgId: row.org_id, status: row.status };
}
