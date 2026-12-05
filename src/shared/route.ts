import type { FastifyReply, FastifyRequest, FastifySchema } from "fastify";
import type { Config } from "./config.ts";
import type { Pool } from "./db.ts";
import { ApiError } from "./errors.ts";
import type { AuthUser } from "./types.ts";

declare module "fastify" {
  interface FastifyRequest {
    user: AuthUser | null;
    token: string | null;
  }
}

export interface AppContext {
  db: Pool;
  config: Config;
}

export type Handler = (req: FastifyRequest, reply: FastifyReply, ctx: AppContext) => Promise<unknown>;

/**
 * One route. auth "user" (the default posture) authenticates before anything else runs, so 401 always wins.
 * auth "public" must also be listed in PUBLIC_ROUTES, or the app refuses to start. The schema is for the
 * OpenAPI document only: handlers validate with parse() after their 404 and 403 checks.
 */
export interface RouteDef {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  auth: "public" | "user";
  schema?: FastifySchema;
  handler: Handler;
}

export interface Worker {
  stop(): Promise<void>;
}

/** What each src/modules/<lane>/index.ts exports as `module`. The app discovers modules by folder. */
export interface AppModule {
  routes: RouteDef[];
  workers?: (ctx: AppContext) => Worker[];
}

/** The authenticated caller on an auth "user" route. */
export function caller(req: FastifyRequest): AuthUser {
  if (!req.user) throw new ApiError("unauthenticated");
  return req.user;
}

/** Path parameters as strings. */
export function pathParams(req: FastifyRequest): Record<string, string> {
  return (req.params ?? {}) as Record<string, string>;
}
