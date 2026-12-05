import { newId, newTicketCode } from "./ids.ts";
import { one, type Queryable } from "./db.ts";
import type { EventRow, OrgRow, TeamRow, TicketRow, TicketTypeRow, UserRow } from "./serialize.ts";
import type { Role, TeamRole, WebhookEventType } from "./types.ts";

// Test data builders: one per entity, with defaults. Tests override only what they care about.
// They write rows directly and are for database tests only, never for app code.

const unique = () => newId().slice(0, 8);

export async function buildUser(db: Queryable, o: Partial<{ email: string; name: string; passwordHash: string }> = {}): Promise<UserRow> {
  const row = await one<UserRow>(
    db,
    "INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, email, name, created_at",
    [newId(), o.email ?? `user-${unique()}@example.test`, o.name ?? "Test User", o.passwordHash ?? "not-a-real-hash"],
  );
  if (!row) throw new Error("buildUser failed");
  return row;
}

export async function buildOrg(db: Queryable, owner: { id: string }, o: Partial<{ name: string; slug: string }> = {}): Promise<OrgRow> {
  const row = await one<OrgRow>(db, "INSERT INTO orgs (id, name, slug) VALUES ($1, $2, $3) RETURNING id, name, slug, created_at", [
    newId(),
    o.name ?? "Test Org",
    o.slug ?? `org-${unique()}`,
  ]);
  if (!row) throw new Error("buildOrg failed");
  await addMember(db, row.id, owner.id, "owner");
  return row;
}

export async function addMember(db: Queryable, orgId: string, userId: string, role: Role): Promise<void> {
  await db.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)", [orgId, userId, role]);
}

export async function buildEvent(
  db: Queryable,
  orgId: string,
  o: Partial<{ title: string; status: EventRow["status"]; timezone: string; startsAt: Date; endsAt: Date }> = {},
): Promise<EventRow> {
  const startsAt = o.startsAt ?? new Date(Date.now() + 30 * 86_400_000);
  const endsAt = o.endsAt ?? new Date(startsAt.getTime() + 3 * 3_600_000);
  const local = (d: Date) => d.toISOString().slice(0, 16);
  const row = await one<EventRow>(
    db,
    `INSERT INTO events (id, org_id, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, status)
     VALUES ($1, $2, $3, '', $4, $5, $6, $7, $8, $9) RETURNING *`,
    [newId(), orgId, o.title ?? "Test Event", o.timezone ?? "UTC", local(startsAt), local(endsAt), startsAt, endsAt, o.status ?? "published"],
  );
  if (!row) throw new Error("buildEvent failed");
  return row;
}

export async function buildTicketType(
  db: Queryable,
  eventId: string,
  o: Partial<{ name: string; priceCents: number; quantity: number; maxPerOrder: number }> = {},
): Promise<TicketTypeRow> {
  const row = await one<TicketTypeRow>(
    db,
    "INSERT INTO ticket_types (id, event_id, name, price_cents, quantity, max_per_order) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
    [newId(), eventId, o.name ?? "General", o.priceCents ?? 2500, o.quantity ?? 100, o.maxPerOrder ?? 10],
  );
  if (!row) throw new Error("buildTicketType failed");
  return row;
}

export async function buildCompTicket(db: Queryable, tt: TicketTypeRow, orgId: string, o: Partial<{ email: string; name: string }> = {}): Promise<TicketRow> {
  await db.query("UPDATE ticket_types SET issued = issued + 1 WHERE id = $1", [tt.id]);
  const row = await one<TicketRow>(
    db,
    `INSERT INTO tickets (id, ticket_type_id, event_id, org_id, holder_email, holder_name, code, price_cents)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0) RETURNING *`,
    [newId(), tt.id, tt.event_id, orgId, o.email ?? `guest-${unique()}@example.test`, o.name ?? "Guest", newTicketCode()],
  );
  if (!row) throw new Error("buildCompTicket failed");
  return row;
}

export async function buildWebhook(
  db: Queryable,
  orgId: string,
  o: Partial<{ url: string; events: WebhookEventType[]; secret: string; leadUserId: string }> = {},
): Promise<{ id: string; org_id: string }> {
  const row = await one<{ id: string; org_id: string }>(
    db,
    "INSERT INTO webhooks (id, org_id, url, event_types, secret, lead_user_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, org_id",
    [newId(), orgId, o.url ?? "http://93.184.215.14/hook", o.events ?? ["order.paid"], o.secret ?? `secret-${unique()}`, o.leadUserId ?? null],
  );
  if (!row) throw new Error("buildWebhook failed");
  return row;
}

export async function buildTeam(db: Queryable, orgId: string, parent: TeamRow | null = null, name = "Team"): Promise<TeamRow> {
  const row = await one<TeamRow>(
    db,
    "INSERT INTO teams (id, org_id, name, parent_team_id, depth) VALUES ($1, $2, $3, $4, $5) RETURNING id, org_id, name, parent_team_id, depth, created_at",
    [newId(), orgId, name, parent?.id ?? null, parent ? parent.depth + 1 : 1],
  );
  if (!row) throw new Error("buildTeam failed");
  return row;
}

export async function addTeamMember(db: Queryable, team: TeamRow, userId: string, role: TeamRole): Promise<void> {
  await db.query("INSERT INTO team_memberships (team_id, org_id, user_id, role) VALUES ($1, $2, $3, $4)", [team.id, team.org_id, userId, role]);
}

export async function setEventTeam(db: Queryable, eventId: string, teamId: string | null): Promise<void> {
  await db.query("UPDATE events SET team_id = $2 WHERE id = $1", [eventId, teamId]);
}
