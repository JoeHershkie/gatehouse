import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { type IncomingMessage, STATUS_CODES } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import Fastify, { type ConnectionError, type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import swagger from "@fastify/swagger";
import { authenticate } from "./shared/auth.ts";
import { pgCode } from "./shared/db.ts";
import { ApiError, errorBody, notFound } from "./shared/errors.ts";
import { PUBLIC_ROUTES } from "./shared/public-routes.ts";
import type { AppContext, AppModule, RouteDef } from "./shared/route.ts";
import { INVALID_JSON, UNSUPPORTED_BODY } from "./shared/validate.ts";

export const JSON_BODY_LIMIT = 1_048_576;
export const MULTIPART_FILE_LIMIT = 5 * 1_048_576;
export const REQUEST_TIMEOUT_MS = 60_000;

/** Sent on every response unless the route set its own value (the cover image sets its own caching). */
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
} as const;

/** Requests Node rejects before Fastify sees them (headers too large, malformed HTTP, timed out) still
 * get the spec's error body. */
function clientError(err: ConnectionError, socket: Socket): void {
  if (err.code === "ECONNRESET" || socket.destroyed) return;
  const tooLarge = err.code === "HPE_HEADER_OVERFLOW";
  const timedOut = err.code === "ERR_HTTP_REQUEST_TIMEOUT";
  const status = tooLarge ? 413 : 400;
  const body = JSON.stringify(
    tooLarge
      ? errorBody("payload_too_large", "Request headers too large")
      : errorBody("validation_error", timedOut ? "Request timed out" : "Malformed request"),
  );
  if (socket.writable && socket.bytesWritten === 0) {
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
    );
  } else {
    socket.destroy();
  }
}

const MODULES_DIR = join(import.meta.dirname, "modules");

export async function loadModules(): Promise<AppModule[]> {
  const names = readdirSync(MODULES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const mods: AppModule[] = [];
  for (const name of names) {
    const mod = (await import(join(MODULES_DIR, name, "index.ts"))) as { module?: AppModule };
    if (!mod.module) throw new Error(`src/modules/${name}/index.ts must export "module"`);
    mods.push(mod.module);
  }
  return mods;
}

function stripProto(key: string, value: unknown): unknown {
  return key === "__proto__" || key === "constructor" ? undefined : value;
}

const DRAIN_LIMIT = 64 * 1_048_576;

/** Read and discard the rest of a refused upload before answering, so the client, still sending, reads the
 * 413 instead of a connection reset. Bounded by size and time. */
function drain(raw: IncomingMessage): Promise<void> {
  if (raw.readableEnded || raw.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    let seen = 0;
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 10_000);
    raw.on("data", (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > DRAIN_LIMIT) done();
    });
    raw.once("end", done);
    raw.once("error", done);
    raw.once("close", done);
    raw.resume();
  });
}

/** No row can have an id containing NUL (Postgres refuses it in text), so such a path is a 404. */
function rejectNulIds(params: unknown): void {
  if (typeof params !== "object" || params === null) return;
  for (const v of Object.values(params)) if (typeof v === "string" && v.includes("\u0000")) throw notFound();
}

/** NUL cannot reach Postgres in a query value either; drop it, so `?org=%00` is just an unknown slug. */
function stripNulQuery(query: unknown): void {
  if (typeof query !== "object" || query === null) return;
  const q = query as Record<string, unknown>;
  for (const [k, v] of Object.entries(q)) if (typeof v === "string" && v.includes("\u0000")) q[k] = v.replaceAll("\u0000", "");
}

function register(app: FastifyInstance, ctx: AppContext, route: RouteDef): void {
  const id = `${route.method} ${route.url}`;
  if (route.auth === "public" && !PUBLIC_ROUTES.has(id)) throw new Error(`${id} is public but not in PUBLIC_ROUTES`);
  if (route.auth !== "public" && route.auth !== "user") throw new Error(`${id} declares no auth policy`);
  app.route({
    method: route.method,
    url: route.url,
    ...(route.schema ? { schema: route.schema } : {}),
    onRequest: async (req) => {
      req.user = null;
      req.token = null;
      if (route.auth === "user") {
        const { user, token } = await authenticate(ctx.db, req.headers.authorization);
        req.user = user;
        req.token = token;
      }
      rejectNulIds(req.params);
      stripNulQuery(req.query);
    },
    handler: (req, reply) => route.handler(req, reply, ctx),
  });
}

export async function buildApp(ctx: AppContext, modules: AppModule[]): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: ctx.config.logLevel,
      redact: { paths: ["req.headers.authorization", "*.password", "*.card_number", "*.token", "*.secret"], censor: "[redacted]" },
    },
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    bodyLimit: JSON_BODY_LIMIT,
    requestTimeout: REQUEST_TIMEOUT_MS,
    clientErrorHandler: clientError,
    routerOptions: { maxParamLength: 300 },
    frameworkErrors: (err: FastifyError, _req: FastifyRequest, reply: FastifyReply) => {
      if (err.code === "FST_ERR_MAX_PARAM_LENGTH") void reply.code(404).send(errorBody("not_found", "Not found"));
      else void reply.code(400).send(errorBody("validation_error", "Invalid request"));
    },
  });
  app.decorateRequest("user", null);
  app.decorateRequest("token", null);
  app.setValidatorCompiler(() => () => true);
  app.addHook("onSend", async (_req, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) if (!reply.hasHeader(name)) void reply.header(name, value);
    return payload;
  });

  app.removeAllContentTypeParsers();
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const text = typeof body === "string" ? body : body.toString("utf8");
    if (text.trim() === "") return done(null, undefined);
    try {
      done(null, JSON.parse(text, stripProto));
    } catch {
      done(null, INVALID_JSON);
    }
  });
  await app.register(multipart, { limits: { fileSize: MULTIPART_FILE_LIMIT, files: 1, fields: 10, fieldSize: 1024, parts: 20 } });
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, _body, done) => done(null, UNSUPPORTED_BODY));

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Gatehouse API", version: "1.0.0" },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
      security: [{ bearer: [] }],
    },
  });

  app.setErrorHandler(async (err: FastifyError, req, reply) => {
    const status = err instanceof ApiError ? err.status : typeof err.statusCode === "number" ? err.statusCode : 500;
    if (status === 413) await drain(req.raw);
    if (err instanceof ApiError) return reply.code(err.status).send(errorBody(err.code, err.message));
    if (status === 413) return reply.code(413).send(errorBody("payload_too_large", "Request too large"));
    if (status === 404) return reply.code(404).send(errorBody("not_found", "Not found"));
    if (status === 429) return reply.code(429).send(errorBody("rate_limited", "Too many requests"));
    if (status >= 400 && status < 500) return reply.code(400).send(errorBody("validation_error", "Invalid input"));
    if ((pgCode(err) ?? "").startsWith("22")) return reply.code(400).send(errorBody("validation_error", "Invalid input"));
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: { code: "internal_error", message: "Internal server error" } });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send(errorBody("not_found", "Not found")));

  const core: RouteDef[] = [
    { method: "GET", url: "/api/health", auth: "public", handler: () => Promise.resolve({ status: "ok" }) },
    { method: "GET", url: "/openapi.json", auth: "public", schema: { hide: true }, handler: () => Promise.resolve(app.swagger()) },
  ];
  for (const route of [...core, ...modules.flatMap((m) => m.routes)]) register(app, ctx, route);
  await app.ready();
  return app;
}
