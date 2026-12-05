import { newId } from "./ids.ts";
import type { Queryable } from "./db.ts";
import type { WebhookEventType } from "./types.ts";

/**
 * Record a webhook event for every webhook of the org subscribed to `type`. Call it inside the same
 * transaction as the change it reports, so the event exists exactly once if and only if the change
 * commits. The webhooks lane's worker delivers rows from webhook_deliveries. `data` must never hold
 * ticket codes: build it with the serializers' webhook variants.
 * `eventId` is the event the change belongs to. An owner's webhook (lead_user_id null) gets every
 * subscribed event; a lead's webhook gets it only if its lead leads that event now, that is, is lead
 * of the event's team or one of its ancestors (Addendum A, "Leads").
 */
export async function enqueueWebhookEvent(
  db: Queryable,
  orgId: string,
  type: WebhookEventType,
  data: Record<string, unknown>,
  eventId: string | null,
): Promise<void> {
  const id = newId();
  const createdAt = new Date().toISOString();
  const payload = { id, type, created_at: createdAt, data };
  await db.query(
    `WITH RECURSIVE chain AS (
       SELECT t.id, t.parent_team_id FROM events e JOIN teams t ON t.org_id = e.org_id AND t.id = e.team_id
        WHERE e.id = $5 AND e.org_id = $2
       UNION
       SELECT p.id, p.parent_team_id FROM teams p JOIN chain c ON p.id = c.parent_team_id
     )
     INSERT INTO webhook_deliveries (id, event_id, webhook_id, org_id, type, payload)
     SELECT gen_random_uuid()::text, $1, w.id, w.org_id, $3, $4::jsonb
       FROM webhooks w
      WHERE w.org_id = $2 AND $3 = ANY (w.event_types)
        AND (w.lead_user_id IS NULL
             OR EXISTS (SELECT 1 FROM team_memberships tm JOIN chain c ON c.id = tm.team_id
                         WHERE tm.org_id = $2 AND tm.user_id = w.lead_user_id AND tm.role = 'lead'))
        FOR KEY SHARE OF w`,
    [id, orgId, type, JSON.stringify(payload), eventId],
  );
}
