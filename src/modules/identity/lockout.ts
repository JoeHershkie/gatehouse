import { type Pool, type Queryable, one, withTx } from "../../shared/db.ts";
import type { Worker } from "../../shared/route.ts";

export const LOCKOUT_MAX_FAILURES = 10;
export const LOCKOUT_WINDOW_SECONDS = 60;

export type LoginOutcome = "locked" | "succeeded" | "failed";

const RECENT_FAILURES =
  "SELECT count(*)::int AS n FROM login_failures WHERE email_lower = lower($1) AND created_at > clock_timestamp() - make_interval(secs => $2)";

async function recentFailures(db: Queryable, email: string): Promise<number> {
  return (await one<{ n: number }>(db, RECENT_FAILURES, [email, LOCKOUT_WINDOW_SECONDS]))?.n ?? 0;
}

export async function isLockedOut(db: Queryable, email: string): Promise<boolean> {
  return (await recentFailures(db, email)) >= LOCKOUT_MAX_FAILURES;
}

export async function settleLoginAttempt(db: Pool, email: string, passwordOk: boolean): Promise<LoginOutcome> {
  if (passwordOk) return (await isLockedOut(db, email)) ? "locked" : "succeeded";
  return withTx(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('login:' || lower($1), 0))", [email]);
    if ((await recentFailures(tx, email)) >= LOCKOUT_MAX_FAILURES) return "locked";
    await tx.query("INSERT INTO login_failures (email_lower, created_at) VALUES (lower($1), clock_timestamp())", [email]);
    return "failed";
  });
}

export async function pruneLoginFailures(db: Queryable): Promise<void> {
  await db.query("DELETE FROM login_failures WHERE created_at <= clock_timestamp() - make_interval(secs => $1)", [LOCKOUT_WINDOW_SECONDS]);
}

export const SESSION_RETENTION_SECONDS = 24 * 60 * 60;

export async function pruneSessions(db: Queryable): Promise<void> {
  await db.query(
    `DELETE FROM sessions
      WHERE expires_at <= now() - make_interval(secs => $1)
         OR revoked_at <= now() - make_interval(secs => $1)`,
    [SESSION_RETENTION_SECONDS],
  );
}

export async function pruneStale(db: Queryable): Promise<void> {
  await pruneLoginFailures(db);
  await pruneSessions(db);
}

export function stalePruner(db: Pool, everyMs = 60_000): Worker {
  const timer = setInterval(() => {
    pruneStale(db).catch(() => undefined);
  }, everyMs);
  timer.unref();
  return {
    stop: () => {
      clearInterval(timer);
      return Promise.resolve();
    },
  };
}
