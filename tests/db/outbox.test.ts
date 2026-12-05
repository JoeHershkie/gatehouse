import { after, test } from "node:test";
import assert from "node:assert/strict";
import { buildOrg, buildUser, buildWebhook } from "../../src/shared/builders.ts";
import { one, type Client } from "../../src/shared/db.ts";
import { enqueueWebhookEvent } from "../../src/shared/outbox.ts";
import { testPool } from "./helpers.ts";

const db = testPool();
after(() => db.end());

async function waitUntilBlocked(pid: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const row = await one<{ wait: string | null }>(db, "SELECT wait_event_type AS wait FROM pg_stat_activity WHERE pid = $1", [pid]);
    if (row?.wait === "Lock") return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`backend ${pid} never waited on a lock`);
}

async function pidOf(c: Client): Promise<number> {
  const row = await one<{ pid: number }>(c, "SELECT pg_backend_pid() AS pid");
  if (!row) throw new Error("no backend pid");
  return row.pid;
}

test("an event enqueued while its webhook is being deleted skips that webhook instead of failing the request", async () => {
  const org = await buildOrg(db, await buildUser(db));
  const doomed = await buildWebhook(db, org.id, { events: ["order.paid"] });
  const kept = await buildWebhook(db, org.id, { events: ["order.paid"] });
  const deleter = await db.connect();
  const writer = await db.connect();
  try {
    await deleter.query("BEGIN");
    await deleter.query("DELETE FROM webhooks WHERE id = $1", [doomed.id]);
    await writer.query("BEGIN");
    const writerPid = await pidOf(writer);
    const pending = enqueueWebhookEvent(writer, org.id, "order.paid", { order: { id: "o" } }, null).then(
      () => null,
      (err: unknown) => err,
    );
    await waitUntilBlocked(writerPid);
    await deleter.query("COMMIT");
    assert.equal(await pending, null);
    await writer.query("COMMIT");
  } finally {
    await deleter.query("ROLLBACK").catch(() => undefined);
    await writer.query("ROLLBACK").catch(() => undefined);
    writer.release();
    deleter.release();
  }
  const counts = await one<{ doomed: number; kept: number }>(
    db,
    "SELECT count(*) FILTER (WHERE webhook_id = $1)::int AS doomed, count(*) FILTER (WHERE webhook_id = $2)::int AS kept FROM webhook_deliveries",
    [doomed.id, kept.id],
  );
  assert.deepEqual(counts, { doomed: 0, kept: 1 });
});
