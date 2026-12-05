import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one, type Pool } from "../../../src/shared/db.ts";
import { newId } from "../../../src/shared/ids.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { testPool } from "../helpers.ts";

export interface Harness {
  db: Pool;
  app: FastifyInstance;
  close(): Promise<void>;
}

export async function startHarness(wrap: (db: Pool) => Pool = (db) => db): Promise<Harness> {
  const db = testPool();
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  const app = await buildApp({ db: wrap(db), config: { ...loadConfig(), logLevel: "silent" } }, await loadModules());
  return {
    db,
    app,
    close: async () => {
      await app.close();
      await db.end();
    },
  };
}

export const PASSWORD = "correct horse battery";

export function uniqueEmail(prefix = "user"): string {
  return `${prefix}-${newId().slice(0, 8)}@example.test`;
}

export interface Account {
  id: string;
  email: string;
  token: string;
}

export function call(
  app: FastifyInstance,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {},
    ...(opts.body === undefined ? {} : { payload: opts.body as Record<string, unknown> }),
  });
}

export async function register(app: FastifyInstance, email = uniqueEmail(), name = "Test User"): Promise<Account> {
  const res = await call(app, "POST", "/api/auth/register", { body: { email, password: PASSWORD, name } });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const body = res.json<{ user: { id: string; email: string }; token: string }>();
  return { id: body.user.id, email: body.user.email, token: body.token };
}

export async function createOrg(app: FastifyInstance, owner: Account, slug = `org-${newId().slice(0, 8)}`): Promise<string> {
  const res = await call(app, "POST", "/api/orgs", { token: owner.token, body: { name: "Org", slug } });
  if (res.statusCode !== 201) throw new Error(`create org failed: ${res.statusCode} ${res.body}`);
  return res.json<{ org: { id: string } }>().org.id;
}

export async function addMember(app: FastifyInstance, orgId: string, owner: Account, member: Account, role: "owner" | "staff"): Promise<void> {
  const res = await call(app, "POST", `/api/orgs/${orgId}/members`, { token: owner.token, body: { email: member.email, role } });
  if (res.statusCode !== 201) throw new Error(`add member failed: ${res.statusCode} ${res.body}`);
}

export function errorCode(res: LightMyRequestResponse): string | undefined {
  return res.json<{ error?: { code: string } }>().error?.code;
}
