import { orgAccess, requireVisibleEvent } from "../../shared/access.ts";
import type { Queryable } from "../../shared/db.ts";
import type { EventStatus } from "../../shared/types.ts";

export interface StaffEvent {
  id: string;
  orgId: string;
  status: EventStatus;
}

export async function staffEvent(db: Queryable, orgId: string, eventId: string, userId: string): Promise<StaffEvent> {
  const access = await orgAccess(db, orgId, userId);
  const event = await requireVisibleEvent(db, access, eventId);
  return { id: event.id, orgId: event.org_id, status: event.status };
}
