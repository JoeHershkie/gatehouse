import { createHmac, timingSafeEqual } from "node:crypto";
import { invalid } from "./errors.ts";

export interface PageRequest {
  limit: number;
  afterSeq: number;
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

let cursorKey: Buffer | undefined;

export function setCursorKey(key: string): void {
  cursorKey = Buffer.from(key, "utf8");
}

function sign(payload: string): string {
  if (!cursorKey) throw new Error("cursor key not loaded");
  return createHmac("sha256", cursorKey).update(payload).digest("base64url").slice(0, 22);
}

function encode(scope: string, seq: number): string {
  const payload = Buffer.from(JSON.stringify([scope, seq]), "utf8").toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function decode(scope: string, cursor: string): number {
  const [payload, mac] = cursor.split(".");
  if (!payload || !mac || cursor.split(".").length !== 2) throw invalid("Invalid cursor");
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalid("Invalid cursor");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalid("Invalid cursor");
  }
  if (!Array.isArray(parsed) || parsed[0] !== scope || typeof parsed[1] !== "number" || !Number.isSafeInteger(parsed[1])) {
    throw invalid("Invalid cursor");
  }
  return parsed[1];
}

/**
 * Parse ?limit= and ?cursor=. scope names the list (e.g. "org-events:<orgId>") so a cursor from one list
 * is rejected by another. limit defaults to 50, is capped at 100, and under 1 is 400.
 */
export function parsePage(query: unknown, scope: string): PageRequest {
  const q = (typeof query === "object" && query !== null ? query : {}) as Record<string, unknown>;
  let limit = 50;
  if (q.limit !== undefined) {
    const raw = q.limit;
    if (typeof raw !== "string" || !/^-?\d+$/.test(raw.trim())) throw invalid("limit must be an integer");
    const n = Number(raw.trim());
    if (n < 1) throw invalid("limit must be at least 1");
    limit = Math.min(n, 100);
  }
  let afterSeq = 0;
  if (q.cursor !== undefined) {
    if (typeof q.cursor !== "string" || q.cursor === "") throw invalid("Invalid cursor");
    afterSeq = decode(scope, q.cursor);
  }
  return { limit, afterSeq };
}

/** Rows must be fetched with `seq > afterSeq ORDER BY seq LIMIT limit + 1`. */
export function toPage<R extends { seq: number }, T>(rows: R[], req: PageRequest, scope: string, map: (row: R) => T): Page<T> {
  const more = rows.length > req.limit;
  const kept = more ? rows.slice(0, req.limit) : rows;
  const last = kept[kept.length - 1];
  return {
    items: kept.map(map),
    next_cursor: more && last ? encode(scope, last.seq) : null,
  };
}
