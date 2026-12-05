import { createHash } from "node:crypto";
import { ApiError } from "./errors.ts";
import { randomToken } from "./ids.ts";
import { one, type Queryable } from "./db.ts";
import type { AuthUser } from "./types.ts";

export const TOKEN_TTL_SECONDS = 24 * 60 * 60;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Issue a bearer token for a user. Only the SHA-256 of the token is stored. */
export async function issueToken(db: Queryable, userId: string): Promise<string> {
  const token = randomToken(32);
  await db.query(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))",
    [hashToken(token), userId, TOKEN_TTL_SECONDS],
  );
  return token;
}

export async function revokeToken(db: Queryable, token: string): Promise<void> {
  await db.query("UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [hashToken(token)]);
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer ([A-Za-z0-9_\-.~+/]+=*)$/.exec(header.trim());
  return m?.[1] ?? null;
}

/** Resolve a bearer token to its user, or throw 401 unauthenticated (missing, unknown, expired or revoked). */
export async function authenticate(db: Queryable, header: string | undefined): Promise<{ user: AuthUser; token: string }> {
  const token = bearerToken(header);
  if (!token || token.length > 512) throw new ApiError("unauthenticated");
  const row = await one<AuthUser>(
    db,
    `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [hashToken(token)],
  );
  if (!row) throw new ApiError("unauthenticated");
  return { user: row, token };
}
