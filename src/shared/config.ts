import { readFileSync } from "node:fs";

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
  return n;
}

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url) return url;
  const file = process.env.DB_PASSWORD_FILE;
  const password = file ? readFileSync(file, "utf8").trim() : (process.env.DB_PASSWORD ?? "");
  const user = process.env.DB_USER ?? "gatehouse";
  const host = process.env.DB_HOST ?? "localhost";
  const port = process.env.DB_PORT ?? "5432";
  const name = process.env.DB_NAME ?? "gatehouse";
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(name)}`;
}

export interface Config {
  port: number;
  databaseUrl: string;
  orderHoldSeconds: number;
  webhookRetryBaseSeconds: number;
  webhookAllowedHosts: ReadonlySet<string>;
  logLevel: string;
}

export function loadConfig(): Config {
  return {
    port: intEnv("PORT", 8080),
    databaseUrl: databaseUrl(),
    orderHoldSeconds: intEnv("ORDER_HOLD_SECONDS", 600),
    webhookRetryBaseSeconds: intEnv("WEBHOOK_RETRY_BASE_SECONDS", 2),
    webhookAllowedHosts: new Set(
      (process.env.WEBHOOK_ALLOWED_HOSTS ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h !== ""),
    ),
    logLevel: process.env.LOG_LEVEL ?? "info",
  };
}
