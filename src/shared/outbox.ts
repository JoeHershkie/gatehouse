import { newId } from "./ids.ts";
import type { Queryable } from "./db.ts";
import type { WebhookEventType } from "./types.ts";

/**
 * Record a webhook event for every webhook of the org subscribed to `type`. Call it inside the same
 * transaction as the change it reports, so the event exists exactly once if and only if the change
 * commits. The webhooks lane's worker delivers rows from webhook_deliveries. `data` must never hold
 * ticket codes: build it with the serializers' webhook variants. The webhooks are locked FOR KEY SHARE
 * as they are read, so one deleted meanwhile is skipped rather than failing the insert's foreign key.
 */
export async function enqueueWebhookEvent(db: Queryable, orgId: string, type: WebhookEventType, data: Record<string, unknown>): Promise<void> {
  const eventId = newId();
  const createdAt = new Date().toISOString();
  const payload = { id: eventId, type, created_at: createdAt, data };
  await db.query(
    `INSERT INTO webhook_deliveries (id, event_id, webhook_id, org_id, type, payload)
     SELECT gen_random_uuid()::text, $1, w.id, w.org_id, $3, $4::jsonb
       FROM webhooks w WHERE w.org_id = $2 AND $3 = ANY (w.event_types)
        FOR KEY SHARE OF w`,
    [eventId, orgId, type, JSON.stringify(payload)],
  );
}
