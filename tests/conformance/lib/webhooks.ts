import { createServer } from "node:http";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createHmac } from "node:crypto";
import { eventually } from "./http.ts";

export const ALLOWED_HOSTS = (process.env.WEBHOOK_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
export const RECEIVER_HOST =
  process.env.CONFORMANCE_WEBHOOK_HOST || ALLOWED_HOSTS.find((h) => h.toLowerCase() === "host.docker.internal") || ALLOWED_HOSTS[0] || "host.docker.internal";
export const WEBHOOKS_SKIP: string | false = ALLOWED_HOSTS.length
  ? false
  : "webhook delivery needs a stack and suite started with WEBHOOK_ALLOWED_HOSTS=host.docker.internal (the receiver's host)";

export interface Delivered {
  path: string;
  method: string;
  headers: IncomingHttpHeaders;
  raw: string;
  body: { id: string; type: string; created_at: string; data: Record<string, unknown> };
  at: number;
}

export type Handler = (d: Delivered, n: number, res: ServerResponse) => void;

export interface Receiver {
  url: (path?: string) => string;
  received: Delivered[];
  onPath: (path: string, h: Handler) => void;
  waitFor: (what: string, pred: (d: Delivered[]) => boolean, timeoutMs?: number) => Promise<Delivered[]>;
  close: () => Promise<void>;
}

export async function startReceiver(): Promise<Receiver> {
  const received: Delivered[] = [];
  const handlers = new Map<string, Handler>();
  const counts = new Map<string, number>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: Delivered["body"];
      try {
        body = JSON.parse(raw) as Delivered["body"];
      } catch {
        body = { id: "", type: "", created_at: "", data: {} };
      }
      const path = req.url ?? "/";
      const d: Delivered = { path, method: req.method ?? "", headers: req.headers, raw, body, at: Date.now() };
      received.push(d);
      const n = (counts.get(path) ?? 0) + 1;
      counts.set(path, n);
      const h = handlers.get(path);
      if (h) h(d, n, res);
      else res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "0.0.0.0", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: (path = `/hook-${Math.random().toString(36).slice(2)}`) => `http://${RECEIVER_HOST}:${port}${path}`,
    received,
    onPath: (path, h) => handlers.set(path, h),
    waitFor: (what, pred, timeoutMs = 20_000) => eventually(what, () => Promise.resolve(pred(received) ? received : undefined), timeoutMs),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export function pathOf(url: string): string {
  return new URL(url).pathname;
}

export function sign(secret: string, timestamp: string, raw: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex")}`;
}
