import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one, withTx } from "../../../src/shared/db.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
const config = { ...loadConfig(), logLevel: "silent" };
let app: FastifyInstance;

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, await loadModules());
});
after(async () => {
  await app.close();
  await db.end();
});

async function reserveOne(ticketTypeId: string): Promise<boolean> {
  return withTx(db, async (tx) => {
    const row = await one<{ quantity: number; reserved: number; issued: number }>(
      tx,
      "SELECT quantity, reserved, issued FROM ticket_types WHERE id = $1 FOR NO KEY UPDATE",
      [ticketTypeId],
    );
    if (!row || row.quantity - row.reserved - row.issued < 1) return false;
    await tx.query("UPDATE ticket_types SET reserved = reserved + 1 WHERE id = $1", [ticketTypeId]);
    return true;
  });
}

test("lowering quantity while units are being reserved never leaves quantity below reserved + issued", async () => {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const event = await buildEvent(db, org.id, { status: "published" });
  const tt = await buildTicketType(db, event.id, { quantity: 40 });
  const token = await issueToken(db, owner.id);
  const patches = [30, 25, 20, 15, 10].map((quantity) =>
    app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/events/${event.id}/ticket-types/${tt.id}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { quantity },
    }),
  );
  const reservations = Array.from({ length: 30 }, () => reserveOne(tt.id));
  const [patched, reserved] = await Promise.all([Promise.all(patches), Promise.all(reservations)]);
  for (const res of patched) {
    assert.ok(res.statusCode === 200 || res.statusCode === 409, res.body);
    if (res.statusCode === 409) assert.equal(res.json<{ error: { code: string } }>().error.code, "quantity_below_sold");
  }
  const final = await one<{ quantity: number; reserved: number; issued: number }>(
    db,
    "SELECT quantity, reserved, issued FROM ticket_types WHERE id = $1",
    [tt.id],
  );
  assert.ok(final);
  assert.ok(final.reserved + final.issued <= final.quantity);
  assert.equal(final.reserved, reserved.filter(Boolean).length);
});
