import { createPool, type Pool } from "../../src/shared/db.ts";

export function testPool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set: run database tests through scripts/with-db.sh");
  return createPool(url);
}
