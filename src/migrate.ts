import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./shared/config.ts";
import { type Client, createPool, withTx } from "./shared/db.ts";

const DIR = join(import.meta.dirname, "..", "db", "migrations");

/** The role the app connects as: no superuser, no DDL, and the ledger is select and insert only, so
 * even injected SQL could not rewrite money history or disable its append-only triggers. */
export const APP_ROLE = "gatehouse_app";

/** Create the app role if missing and grant it exactly what the app needs. Runs after every migration
 * pass, so tables a later migration adds are granted too. With a password the role can log in. */
async function grantAppRole(c: Client, password: string | null): Promise<void> {
  await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN CREATE ROLE ${APP_ROLE} NOLOGIN; END IF;
    END $$`);
  await c.query(`ALTER ROLE ${APP_ROLE} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
  if (password !== null) await c.query(`ALTER ROLE ${APP_ROLE} LOGIN PASSWORD ${c.escapeLiteral(password)}`);
  await c.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
  await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`);
  await c.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`);
  await c.query(`REVOKE UPDATE, DELETE, TRUNCATE ON ledger_entries FROM ${APP_ROLE}`);
  await c.query(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON app_config FROM ${APP_ROLE}`);
  await c.query(`REVOKE ALL ON schema_migrations FROM ${APP_ROLE}`);
}

function appRolePassword(): string | null {
  const file = process.env.APP_DB_PASSWORD_FILE;
  return file ? readFileSync(file, "utf8").trim() : null;
}

export async function migrate(databaseUrl: string, appPassword: string | null = null): Promise<string[]> {
  const pool = createPool(databaseUrl);
  try {
    for (let i = 0; ; i++) {
      try {
        await pool.query("SELECT 1");
        break;
      } catch (err) {
        if (i >= 60) throw err;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    const applied: string[] = [];
    await withTx(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(727274)");
      await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      const done = new Set((await c.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
      for (const file of readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort()) {
        if (done.has(file)) continue;
        await c.query(readFileSync(join(DIR, file), "utf8"));
        await c.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        applied.push(file);
      }
      await grantAppRole(c, appPassword);
    });
    return applied;
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  const applied = await migrate(loadConfig().databaseUrl, appRolePassword());
  process.stdout.write(`${JSON.stringify({ msg: "migrations applied", applied })}\n`);
}
