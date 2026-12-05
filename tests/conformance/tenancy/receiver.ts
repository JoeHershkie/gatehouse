import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const ALLOWED = (process.env.WEBHOOK_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
const HOST = process.env.CONFORMANCE_WEBHOOK_HOST || ALLOWED.find((h) => h.toLowerCase() === "host.docker.internal") || ALLOWED[0] || "host.docker.internal";

export const HOOKS_SKIP: string | false = ALLOWED.length ? false : "webhook delivery needs the stack and the suite started with WEBHOOK_ALLOWED_HOSTS=host.docker.internal";

export interface Hit {
  path: string;
  raw: string;
  type: string;
}

export interface Inbox {
  url: (label: string) => string;
  hits: Hit[];
  at: (url: string) => Hit[];
  close: () => Promise<void>;
}

function typeOf(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { type?: unknown };
    return typeof parsed.type === "string" ? parsed.type : "";
  } catch {
    return "";
  }
}

export async function inbox(): Promise<Inbox> {
  const hits: Hit[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      hits.push({ path: req.url ?? "/", raw, type: typeOf(raw) });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "0.0.0.0", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: (label) => `http://${HOST}:${port}/${label}-${Math.random().toString(36).slice(2)}`,
    hits,
    at: (url) => hits.filter((h) => h.path === new URL(url).pathname),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
