import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const BASE = (process.env.CONFORMANCE_BASE_URL || process.env.BASE_URL || "http://localhost:8080").replace(/\/$/, "");

export interface Reply {
  status: number;
  json: unknown;
  text: string;
  code: string | undefined;
  req: string;
}

export interface Send {
  token?: string | undefined;
  body?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
  idem?: string;
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function send(method: string, path: string, o: Send = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  let payload: string | FormData | undefined;
  if (o.form !== undefined) payload = o.form;
  else if (o.body !== undefined) {
    payload = JSON.stringify(o.body);
    headers["content-type"] = "application/json";
  }
  if (o.token !== undefined) headers.authorization = `Bearer ${o.token}`;
  if (o.idem !== undefined) headers["idempotency-key"] = o.idem;
  const req = `${method} ${path}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}${path}`, { method, headers, body: payload, redirect: "manual", signal: AbortSignal.timeout(30_000) });
      const text = await r.text();
      let json: unknown = null;
      try {
        json = text.length ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      const e = (json as { error?: { code?: unknown } } | null)?.error;
      const code = e && typeof e === "object" && typeof e.code === "string" ? e.code : undefined;
      return { status: r.status, json, text, code, req };
    } catch (err) {
      const cause = err instanceof Error ? (err.cause as { code?: string } | undefined) : undefined;
      if (cause?.code === "ECONNREFUSED" && Date.now() < deadline) {
        await pause(250);
        continue;
      }
      throw err;
    }
  }
}

function brief(r: Reply): string {
  return `${r.req} -> ${r.status} ${r.text.length > 240 ? `${r.text.slice(0, 240)}...` : r.text}`;
}

export function deny(r: Reply, status: number, code: string, who: string): void {
  assert.equal(r.status, status, `${who}: expected ${status} ${code}, got ${brief(r)}`);
  assert.equal(r.code, code, `${who}: expected error code ${code}, got ${brief(r)}`);
  const msg = (r.json as { error?: { message?: unknown } }).error?.message;
  assert.equal(typeof msg, "string", `${who}: error.message must be a string, got ${brief(r)}`);
}

export function ok<T>(r: Reply, status: number, who: string): T {
  assert.equal(r.status, status, `${who}: expected ${status}, got ${brief(r)}`);
  return r.json as T;
}

export const tag = (): string => randomUUID().replace(/-/g, "").slice(0, 12);
export const idem = (): string => `tenancy-${randomUUID()}`;
export const ghost = (): string => randomUUID();
