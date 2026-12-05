import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one, type Pool } from "../../../src/shared/db.ts";
import { newId } from "../../../src/shared/ids.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import type { EventRow, OrgRow, TicketTypeRow, UserRow } from "../../../src/shared/serialize.ts";
import type { Role } from "../../../src/shared/types.ts";
import { testPool } from "../helpers.ts";

export interface Actor {
  user: UserRow;
  token: string;
}

export interface Harness {
  db: Pool;
  app: FastifyInstance;
  close(): Promise<void>;
}

export const HOLD_SECONDS = 600;

export async function startHarness(): Promise<Harness> {
  const db = testPool();
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  const config = { ...loadConfig(), logLevel: "silent", orderHoldSeconds: HOLD_SECONDS };
  const app = await buildApp({ db, config }, await loadModules());
  return {
    db,
    app,
    async close() {
      await app.close();
      await db.end();
    },
  };
}

export async function actor(db: Pool, o: Partial<{ email: string; name: string }> = {}): Promise<Actor> {
  const user = await buildUser(db, o);
  return { user, token: await issueToken(db, user.id) };
}

export interface Shop {
  owner: Actor;
  org: OrgRow;
  event: EventRow;
  tt: TicketTypeRow;
}

export async function shop(
  db: Pool,
  o: Partial<{ quantity: number; priceCents: number; maxPerOrder: number; status: EventRow["status"]; startsAt: Date }> = {},
): Promise<Shop> {
  const owner = await actor(db);
  const org = await buildOrg(db, owner.user);
  const event = await buildEvent(db, org.id, { status: o.status ?? "published", ...(o.startsAt ? { startsAt: o.startsAt } : {}) });
  const tt = await buildTicketType(db, event.id, {
    quantity: o.quantity ?? 100,
    priceCents: o.priceCents ?? 2500,
    maxPerOrder: o.maxPerOrder ?? 10,
  });
  return { owner, org, event, tt };
}

export async function member(db: Pool, orgId: string, role: Role): Promise<Actor> {
  const a = await actor(db);
  await addMember(db, orgId, a.user.id, role);
  return a;
}

export function call(
  app: FastifyInstance,
  who: Actor,
  method: "GET" | "POST" | "DELETE",
  url: string,
  payload?: unknown,
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${who.token}`, ...headers },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

export function buy(
  app: FastifyInstance,
  who: Actor,
  eventId: string,
  items: { ticket_type_id: string; quantity: number }[],
  key: string = newId(),
): Promise<LightMyRequestResponse> {
  return call(app, who, "POST", `/api/events/${eventId}/orders`, { items }, { "idempotency-key": key });
}

export interface OrderBody {
  order: { id: string; status: string; total_cents: number; expires_at: string | null; card_last4: string | null; items: unknown[] };
  tickets: { id: string; code?: string; holder_email: string; status: string }[];
}

export function errorCode(res: LightMyRequestResponse): string {
  return res.json<{ error: { code: string } }>().error.code;
}

export async function counters(db: Pool, ttId: string): Promise<{ reserved: number; issued: number }> {
  const row = await one<{ reserved: number; issued: number }>(db, "SELECT reserved, issued FROM ticket_types WHERE id = $1", [ttId]);
  if (!row) throw new Error("ticket type missing");
  return row;
}

export async function backdate(db: Pool, orderId: string): Promise<void> {
  await db.query("UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1", [orderId]);
}
