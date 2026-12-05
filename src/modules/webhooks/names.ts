import { isIP } from "node:net";
import { blockReason } from "./address.ts";

const INTERNAL_NAMES: ReadonlySet<string> = new Set([
  "localhost",
  "localhost6",
  "localdomain",
  "localdomain6",
  "ip6-localhost",
  "ip6-loopback",
  "localtest.me",
  "lvh.me",
  "vcap.me",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

const INTERNAL_SUFFIXES: readonly string[] = [".localhost", ".localdomain", ".localdomain6", ".localtest.me", ".lvh.me", ".vcap.me", ".internal", ".local", ".home.arpa", ".lan", ".intranet", ".corp"];

function blockedLiteral(candidate: string): boolean {
  return isIP(candidate) !== 0 && blockReason(candidate) !== null;
}

function embeddedAddresses(labels: readonly string[]): string[] {
  const found: string[] = [];
  for (let i = 0; i + 4 <= labels.length; i++) {
    const quad = labels.slice(i, i + 4);
    if (quad.every((l) => /^\d{1,3}$/.test(l))) found.push(quad.join("."));
  }
  for (const label of labels) {
    for (const m of label.matchAll(/(?:^|[^\d])(\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3})(?=$|[^\d])/g)) {
      if (m[1]) found.push(m[1].replaceAll("-", "."));
    }
    if (/^[0-9a-f]{8}$/.test(label)) {
      const n = Number.parseInt(label, 16);
      found.push([24, 16, 8, 0].map((s) => String((n >>> s) & 0xff)).join("."));
    }
    if (label.includes("--") || label.split("-").length > 4) found.push(label.replaceAll("-", ":"));
  }
  return found;
}

export function canonicalName(host: string): string {
  return host.toLowerCase().replace(/\.+$/, "");
}

export function namesInternalTarget(host: string): boolean {
  const name = canonicalName(host);
  if (INTERNAL_NAMES.has(name)) return true;
  if (INTERNAL_SUFFIXES.some((s) => name.endsWith(s))) return true;
  return embeddedAddresses(name.split(".")).some(blockedLiteral);
}

export function imitatesAllowedHost(host: string, allowedHosts: ReadonlySet<string>): boolean {
  const name = canonicalName(host);
  return [...allowedHosts].some((allowed) => allowed !== "" && allowed !== name && name.includes(allowed));
}
