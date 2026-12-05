import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { blockReason } from "./address.ts";

export const MAX_URL_LENGTH = 2048;
const LOOKUP_TIMEOUT_MS = 3000;

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolver = (host: string) => Promise<ResolvedAddress[]>;

export type TargetCheck = { ok: true; address: ResolvedAddress } | { ok: false; reason: string };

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
  if (hostOf(url) === "") return null;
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
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolve(host);
  } catch {
    return { ok: false, reason: "host does not resolve" };
  }
  if (addresses.length === 0) return { ok: false, reason: "host does not resolve" };
  if (!allowedHosts.has(host.toLowerCase())) {
    const blocked = addresses.find((a) => blockReason(a.address) !== null);
    if (blocked) return { ok: false, reason: "host resolves to a blocked address" };
  }
  const preferred = [...addresses].sort((a, b) => a.family - b.family)[0];
  if (!preferred) return { ok: false, reason: "host does not resolve" };
  return { ok: true, address: preferred };
}
