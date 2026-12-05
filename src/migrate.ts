import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./shared/config.ts";
import { createPool, withTx } from "./shared/db.ts";

const DIR = join(import.meta.dirname, "..", "db", "migrations");

export async function migrate(databaseUrl: string): Promise<string[]> {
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
    });
    return applied;
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  const applied = await migrate(loadConfig().databaseUrl);
  process.stdout.write(`${JSON.stringify({ msg: "migrations applied", applied })}\n`);
}
