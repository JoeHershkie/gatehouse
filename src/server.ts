import { buildApp, loadModules } from "./app.ts";
import { loadConfig } from "./shared/config.ts";
import { createPool, one } from "./shared/db.ts";
import { setCursorKey } from "./shared/pagination.ts";
import type { AppContext, Worker } from "./shared/route.ts";

const config = loadConfig();
const db = createPool(config.databaseUrl);

async function waitForDb(): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      const row = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
      if (!row) throw new Error("cursor key missing: run migrations");
      setCursorKey(row.value);
      return;
    } catch (err) {
      if (i >= 60) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

await waitForDb();
const ctx: AppContext = { db, config };
const modules = await loadModules();
const app = await buildApp(ctx, modules);
await app.listen({ host: "0.0.0.0", port: config.port });
const workers: Worker[] = modules.flatMap((m) => m.workers?.(ctx) ?? []);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await Promise.allSettled(workers.map((w) => w.stop()));
  await app.close();
  await db.end();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
