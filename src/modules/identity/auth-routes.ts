import { issueToken, revokeToken } from "../../shared/auth.ts";
import { one, pgCode, withTx } from "../../shared/db.ts";
import { ApiError } from "../../shared/errors.ts";
import { newId } from "../../shared/ids.ts";
import { caller, type RouteDef } from "../../shared/route.ts";
import { serializeUser, type UserRow } from "../../shared/serialize.ts";
import { noBody, parse } from "../../shared/validate.ts";
import { isLockedOut, settleLoginAttempt } from "./lockout.ts";
import { dummyHash, hashPassword, verifyPassword } from "./password.ts";
import { EMAIL_MAX, LoginBody, RegisterBody, mayBeStoredPassword } from "./schemas.ts";

const LOGIN_FAILED = "Invalid email or password";
const USER_COLUMNS = "id, email, name, created_at";

function rateLimited(): ApiError {
  return new ApiError("rate_limited", "Too many failed logins for this email; try again later");
}

export const authRoutes: RouteDef[] = [
  {
    method: "POST",
    url: "/api/auth/register",
    auth: "public",
    schema: { tags: ["auth"], summary: "Register a user", security: [], body: RegisterBody },
    handler: async (req, reply, ctx) => {
      const body = parse(RegisterBody, req.body);
      const passwordHash = await hashPassword(body.password);
      try {
        const result = await withTx(ctx.db, async (tx) => {
          const user = await one<UserRow>(
            tx,
            `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4) RETURNING ${USER_COLUMNS}`,
            [newId(), body.email, body.name, passwordHash],
          );
          if (!user) throw new Error("user insert returned no row");
          const token = await issueToken(tx, user.id);
          return { user: serializeUser(user), token };
        });
        reply.code(201);
        return result;
      } catch (err) {
        if (pgCode(err) === "23505") throw new ApiError("email_taken", "An account with this email already exists");
        throw err;
      }
    },
  },
  {
    method: "POST",
    url: "/api/auth/login",
    auth: "public",
    schema: { tags: ["auth"], summary: "Log in", security: [], body: LoginBody },
    handler: async (req, _reply, ctx) => {
      const body = parse(LoginBody, req.body);
      const storable = mayBeStoredPassword(body.password);
      if (body.email.length > EMAIL_MAX) {
        if (storable) await verifyPassword(body.password, await dummyHash());
        throw new ApiError("unauthenticated", LOGIN_FAILED);
      }
      if (await isLockedOut(ctx.db, body.email)) throw rateLimited();
      const row = storable
        ? await one<UserRow & { password_hash: string }>(
            ctx.db,
            `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email_lower = lower($1)`,
            [body.email],
          )
        : undefined;
      const ok = storable && (await verifyPassword(body.password, row?.password_hash ?? (await dummyHash()))) && row !== undefined;
      const outcome = await settleLoginAttempt(ctx.db, body.email, ok);
      if (outcome === "locked") throw rateLimited();
      if (outcome === "failed" || !row) throw new ApiError("unauthenticated", LOGIN_FAILED);
      const token = await issueToken(ctx.db, row.id);
      return { user: serializeUser(row), token };
    },
  },
  {
    method: "POST",
    url: "/api/auth/logout",
    auth: "user",
    schema: { tags: ["auth"], summary: "Revoke the token used for this request" },
    handler: async (req, reply, ctx) => {
      caller(req);
      noBody(req.body);
      if (req.token) await revokeToken(ctx.db, req.token);
      return reply.code(204).send();
    },
  },
  {
    method: "GET",
    url: "/api/me",
    auth: "user",
    schema: { tags: ["auth"], summary: "The authenticated user" },
    handler: async (req, _reply, ctx) => {
      const me = caller(req);
      const user = await one<UserRow>(ctx.db, `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [me.id]);
      if (!user) throw new ApiError("unauthenticated");
      return { user: serializeUser(user) };
    },
  },
];
