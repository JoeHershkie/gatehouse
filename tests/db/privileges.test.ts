import { after, test } from "node:test";
import assert from "node:assert/strict";
import { APP_ROLE } from "../../src/migrate.ts";
import { many, one, pgCode } from "../../src/shared/db.ts";
import { testPool } from "./helpers.ts";

const db = testPool();
after(() => db.end());

async function asAppRole(sql: string): Promise<string | undefined> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SET LOCAL ROLE ${APP_ROLE}`);
    await c.query(sql);
    return undefined;
  } catch (err) {
    return pgCode(err);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

test("the app's database role is not a superuser and cannot create roles, databases or bypass row security", async () => {
  const role = await one<{ rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolbypassrls: boolean }>(
    db,
    "SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = $1",
    [APP_ROLE],
  );
  assert.deepEqual(role, { rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false });
});

test("the app's role reads and writes every app table, but only reads and appends the ledger and only reads app_config", async () => {
  const tables = await many<{ name: string }>(
    db,
    "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY 1",
  );
  assert.ok(tables.length > 10);
  const expected = (name: string) =>
    name === "ledger_entries" ? ["SELECT", "INSERT"] : name === "app_config" ? ["SELECT"] : ["SELECT", "INSERT", "UPDATE", "DELETE"];
  for (const { name } of tables) {
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      const row = await one<{ has: boolean }>(db, "SELECT has_table_privilege($1, $2, $3) AS has", [APP_ROLE, `public.${name}`, privilege]);
      assert.equal(row?.has, expected(name).includes(privilege), `${privilege} on ${name}`);
    }
  }
});

test("the app's role cannot disable the ledger's append-only triggers, change the schema or run programs", async () => {
  assert.equal(await asAppRole("ALTER TABLE ledger_entries DISABLE TRIGGER ledger_no_update"), "42501");
  assert.equal(await asAppRole("CREATE TABLE stolen (x text)"), "42501");
  assert.equal(await asAppRole("COPY (SELECT 1) TO PROGRAM 'true'"), "42501");
  assert.equal(await asAppRole("UPDATE ledger_entries SET amount_cents = 0"), "42501");
});
