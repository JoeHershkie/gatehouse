import assert from "node:assert/strict";

export const BASE_URL = (process.env.CONFORMANCE_BASE_URL || process.env.BASE_URL || "http://localhost:8080").replace(/\/$/, "");

export interface ApiErrorBody {
  code: string;
  message: string;
}

export interface Res<T> {
  status: number;
  body: T;
  json: unknown;
  text: string;
  bytes: Buffer;
  headers: Headers;
  err: ApiErrorBody | undefined;
  req: string;
  ms: number;
}

export interface ReqOpts {
  token?: string | undefined;
  body?: unknown;
  raw?: string | Buffer | Uint8Array | FormData | undefined;
  headers?: Record<string, string>;
  idem?: string | undefined;
  timeoutMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export { sleep };

function refused(e: unknown): boolean {
  const cause = e instanceof Error ? (e.cause as { code?: string } | undefined) : undefined;
  return cause?.code === "ECONNREFUSED";
}

export async function api<T = Record<string, unknown>>(method: string, path: string, opts: ReqOpts = {}): Promise<Res<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  let payload: string | Uint8Array | FormData | undefined;
  if (opts.raw !== undefined) {
    payload = opts.raw instanceof FormData || typeof opts.raw === "string" ? opts.raw : new Uint8Array(opts.raw);
  } else if (opts.body !== undefined) {
    payload = JSON.stringify(opts.body);
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
  }
  if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
  if (opts.idem !== undefined) headers["idempotency-key"] = opts.idem;
  const url = path.startsWith("http") ? path : `${BASE_URL}${path}`;
  const req = `${method} ${path}`;
  const deadline = Date.now() + Number(process.env.CONFORMANCE_CONNECT_RETRY_MS ?? 30_000);
  for (;;) {
    const started = performance.now();
    try {
      const r = await fetch(url, {
        method,
        headers,
        body: payload,
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
      const bytes = Buffer.from(await r.arrayBuffer());
      const ms = performance.now() - started;
      const text = bytes.toString("utf8");
      let json: unknown = null;
      try {
        json = text.length ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      const e = (json as { error?: unknown } | null)?.error as Partial<ApiErrorBody> | undefined;
      const err = e && typeof e === "object" ? { code: String(e.code), message: String(e.message) } : undefined;
      return { status: r.status, body: json as T, json, text, bytes, headers: r.headers, err, req, ms };
    } catch (e) {
      if (refused(e) && Date.now() < deadline) {
        await sleep(250);
        continue;
      }
      throw e;
    }
  }
}

function brief<T>(res: Res<T>): string {
  const t = res.text.length > 300 ? `${res.text.slice(0, 300)}...` : res.text;
  return `${res.req} -> ${res.status} ${t}`;
}

export function expectStatus<T>(res: Res<T>, status: number): Res<T> {
  assert.equal(res.status, status, `${res.req}: expected ${status}, got ${brief(res)}`);
  return res;
}

export function expectOk<T>(res: Res<T>, status = 200): T {
  expectStatus(res, status);
  return res.body;
}

export const ERROR_CODES: Record<number, string[]> = {
  400: ["validation_error", "invalid_local_time", "invalid_card", "max_per_order_exceeded", "unsupported_media_type", "team_too_deep", "team_cycle", "invalid_promo_code"],
  401: ["unauthenticated"],
  402: ["payment_declined"],
  403: ["forbidden"],
  404: ["not_found"],
  409: [
    "email_taken", "slug_taken", "already_member", "last_owner", "no_ticket_types", "event_cancelled", "quantity_below_sold", "sold_out",
    "sales_closed", "idempotency_conflict", "invalid_order_state", "already_refunded", "ticket_checked_in", "not_sold_out",
    "already_on_waitlist", "already_checked_in", "ticket_void", "team_not_empty",
    "promo_code_taken", "promo_code_exhausted", "promo_code_already_used", "max_redemptions_below_used", "seat_unavailable",
    "transfer_closed", "transfer_limit_reached",
  ],
  413: ["payload_too_large"],
  429: ["rate_limited"],
};

export function expectError<T>(res: Res<T>, status: number, code?: string): void {
  assert.equal(res.status, status, `${res.req}: expected ${status}${code ? ` ${code}` : ""}, got ${brief(res)}`);
  assert.ok(res.err, `${res.req}: expected an {"error":{code,message}} body, got ${brief(res)}`);
  assert.equal(typeof res.err.code, "string", `${res.req}: error.code must be a string`);
  assert.equal(typeof (res.json as { error: { message: unknown } }).error.message, "string", `${res.req}: error.message must be a string, got ${brief(res)}`);
  if (code !== undefined) assert.equal(res.err.code, code, `${res.req}: expected code ${code}, got ${brief(res)}`);
  const allowed = ERROR_CODES[status];
  if (allowed) assert.ok(allowed.includes(res.err.code), `${res.req}: code ${res.err.code} is not one of the spec's ${status} codes`);
}

export const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export function expectIso(value: unknown, what: string): void {
  assert.equal(typeof value, "string", `${what} must be a string timestamp, got ${JSON.stringify(value)}`);
  assert.match(value as string, ISO_Z, `${what} must be UTC ISO 8601 with Z, got ${String(value)}`);
  assert.ok(!Number.isNaN(Date.parse(value as string)), `${what} must parse as a date`);
}

export async function eventually<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs = 15_000, everyMs = 200): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) assert.fail(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(everyMs);
  }
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export async function listAll<T>(path: string, token?: string, limit = 100): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  const sep = path.includes("?") ? "&" : "?";
  for (let i = 0; i < 1000; i++) {
    const q: string = `${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = expectOk(await api<Page<T>>("GET", `${path}${q}`, { token }));
    out.push(...page.items);
    cursor = page.next_cursor;
    if (!cursor) return out;
  }
  return assert.fail(`${path}: more than 1000 pages`);
}
