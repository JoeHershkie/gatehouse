import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { blockReason } from "./address.ts";
import { imitatesAllowedHost, namesInternalTarget } from "./names.ts";

export const MAX_URL_LENGTH = 2048;
const LOOKUP_TIMEOUT_MS = 3000;

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolver = (host: string) => Promise<ResolvedAddress[]>;

export type TargetCheck = { ok: true; address: ResolvedAddress } | { ok: false; reason: "unresolved" | "blocked" };

export function hostOf(url: URL): string {
  const h = url.hostname;
  return h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
}

export function parseWebhookUrl(raw: string): URL | null {
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  const host = hostOf(url);
  if (host === "" || (isIP(host) === 0 && host.replace(/\.$/, "").split(".").includes(""))) return null;
  return url;
}

export const systemResolver: Resolver = async (host) => {
  const literal = isIP(host);
  if (literal !== 0) return [{ address: host, family: literal === 6 ? 6 : 4 }];
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("lookup timed out")), LOOKUP_TIMEOUT_MS);
  });
  try {
    const found = await Promise.race([lookup(host, { all: true, verbatim: true }), timeout]);
    return found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
  } finally {
    clearTimeout(timer);
  }
};

export async function checkTarget(url: URL, allowedHosts: ReadonlySet<string>, resolve: Resolver): Promise<TargetCheck> {
  const host = hostOf(url);
  const allowed = allowedHosts.has(host.toLowerCase());
  const suspectName = !allowed && (namesInternalTarget(host) || imitatesAllowedHost(host, allowedHosts));
  const unresolved: TargetCheck = suspectName ? { ok: false, reason: "blocked" } : { ok: false, reason: "unresolved" };
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolve(host);
  } catch {
    return unresolved;
  }
  if (!allowed && addresses.some((a) => blockReason(a.address) !== null)) return { ok: false, reason: "blocked" };
  const preferred = [...addresses].sort((a, b) => a.family - b.family)[0];
  if (!preferred) return unresolved;
  return { ok: true, address: preferred };
}

export function acceptableAtRegistration(check: TargetCheck): boolean {
  return check.ok || check.reason === "unresolved";
}
