import { isIPv4, isIPv6 } from "node:net";

export type BlockReason =
  | "invalid"
  | "unspecified"
  | "loopback"
  | "private"
  | "cgnat"
  | "link-local"
  | "metadata"
  | "unique-local"
  | "multicast"
  | "documentation"
  | "benchmarking"
  | "reserved";

interface Range {
  base: bigint;
  prefix: number;
  reason: BlockReason;
}

interface EmbeddingRange {
  base: bigint;
  prefix: number;
  v4Offset: number;
}

const METADATA_ADDRESSES: ReadonlySet<string> = new Set(["169.254.169.254", "169.254.170.2", "169.254.169.123", "100.100.100.200", "192.0.0.192"]);
const METADATA_ADDRESSES_V6: readonly string[] = ["fd00:ec2::254", "fd00:ec2::23"];

function v4ToBigInt(ip: string): bigint {
  return ip.split(".").reduce((acc, part) => (acc << 8n) | BigInt(Number(part)), 0n);
}

function hextets(part: string): number[] {
  if (part === "") return [];
  const out: number[] = [];
  for (const piece of part.split(":")) {
    if (piece.includes(".")) {
      const v4 = Number(v4ToBigInt(piece));
      out.push(v4 >>> 16, v4 & 0xffff);
    } else {
      out.push(parseInt(piece, 16));
    }
  }
  return out;
}

function v6ToBigInt(ip: string): bigint {
  const [head = "", tail] = ip.split("::");
  const left = hextets(head);
  const right = tail === undefined ? [] : hextets(tail);
  const fill = tail === undefined ? [] : new Array<number>(8 - left.length - right.length).fill(0);
  return [...left, ...fill, ...right].reduce((acc, h) => (acc << 16n) | BigInt(h), 0n);
}

function v4Range(cidr: string, reason: BlockReason): Range {
  const [ip = "", bits = "32"] = cidr.split("/");
  return { base: v4ToBigInt(ip), prefix: Number(bits), reason };
}

function v6Range(cidr: string, reason: BlockReason): Range {
  const [ip = "", bits = "128"] = cidr.split("/");
  return { base: v6ToBigInt(ip), prefix: Number(bits), reason };
}

const BLOCKED_V4: readonly Range[] = [
  v4Range("0.0.0.0/8", "unspecified"),
  v4Range("10.0.0.0/8", "private"),
  v4Range("100.64.0.0/10", "cgnat"),
  v4Range("127.0.0.0/8", "loopback"),
  v4Range("169.254.0.0/16", "link-local"),
  v4Range("172.16.0.0/12", "private"),
  v4Range("192.0.0.0/24", "reserved"),
  v4Range("192.0.2.0/24", "documentation"),
  v4Range("192.168.0.0/16", "private"),
  v4Range("198.18.0.0/15", "benchmarking"),
  v4Range("198.51.100.0/24", "documentation"),
  v4Range("203.0.113.0/24", "documentation"),
  v4Range("224.0.0.0/4", "multicast"),
  v4Range("240.0.0.0/4", "reserved"),
];

const EMBEDDED_V4: readonly EmbeddingRange[] = [
  { base: v6ToBigInt("::ffff:0:0"), prefix: 96, v4Offset: 0 },
  { base: v6ToBigInt("::ffff:0:0:0"), prefix: 96, v4Offset: 0 },
  { base: v6ToBigInt("64:ff9b::"), prefix: 96, v4Offset: 0 },
  { base: v6ToBigInt("2002::"), prefix: 16, v4Offset: 80 },
];

const BLOCKED_V6: readonly Range[] = [
  v6Range("::/128", "unspecified"),
  v6Range("::1/128", "loopback"),
  v6Range("64:ff9b:1::/48", "private"),
  v6Range("100::/64", "reserved"),
  v6Range("2001::/32", "reserved"),
  v6Range("2001:2::/48", "benchmarking"),
  v6Range("2001:db8::/32", "documentation"),
  v6Range("3fff::/20", "documentation"),
  v6Range("fc00::/7", "unique-local"),
  v6Range("fe80::/10", "link-local"),
  v6Range("fec0::/10", "private"),
  v6Range("ff00::/8", "multicast"),
];

function inRange(value: bigint, bits: number, base: bigint, prefix: number): boolean {
  const shift = BigInt(bits - prefix);
  return value >> shift === base >> shift;
}

function classifyV4(value: bigint): BlockReason | null {
  const dotted = [24n, 16n, 8n, 0n].map((s) => String((value >> s) & 0xffn)).join(".");
  if (METADATA_ADDRESSES.has(dotted)) return "metadata";
  return BLOCKED_V4.find((r) => inRange(value, 32, r.base, r.prefix))?.reason ?? null;
}

function classifyV6(value: bigint): BlockReason | null {
  if (METADATA_ADDRESSES_V6.some((m) => v6ToBigInt(m) === value)) return "metadata";
  if (value === 0n) return "unspecified";
  if (value === 1n) return "loopback";
  for (const e of EMBEDDED_V4) {
    if (inRange(value, 128, e.base, e.prefix)) return classifyV4((value >> BigInt(e.v4Offset)) & 0xffffffffn);
  }
  if (inRange(value, 128, 0n, 96)) return classifyV4(value & 0xffffffffn) ?? "reserved";
  return BLOCKED_V6.find((r) => inRange(value, 128, r.base, r.prefix))?.reason ?? null;
}

export function blockReason(address: string): BlockReason | null {
  const bare = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  const unzoned = bare.split("%")[0] ?? "";
  if (isIPv4(unzoned)) return classifyV4(v4ToBigInt(unzoned));
  if (isIPv6(unzoned)) return classifyV6(v6ToBigInt(unzoned));
  return "invalid";
}

export function isBlockedAddress(address: string): boolean {
  return blockReason(address) !== null;
}
