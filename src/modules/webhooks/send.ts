import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { hostOf, type ResolvedAddress } from "./target.ts";

export const DELIVERY_TIMEOUT_MS = 5000;

export function isDelivered(status: number | null): boolean {
  return status !== null && status >= 200 && status < 300;
}

export interface PostRequest {
  url: URL;
  address: ResolvedAddress;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

function pinnedLookup(address: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address: address.address, family: address.family }]);
    else callback(null, address.address, address.family);
  };
}

export function postPinned(req: PostRequest): Promise<number | null> {
  const client = req.url.protocol === "https:" ? https : http;
  const payload = Buffer.from(req.body, "utf8");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(status);
    };
    const outgoing = client.request({
      protocol: req.url.protocol,
      hostname: hostOf(req.url),
      port: req.url.port === "" ? undefined : Number(req.url.port),
      path: `${req.url.pathname}${req.url.search}`,
      method: "POST",
      agent: false,
      lookup: pinnedLookup(req.address),
      headers: {
        ...req.headers,
        "Content-Type": "application/json",
        "Content-Length": String(payload.length),
        "User-Agent": "Gatehouse-Webhooks/1",
      },
    });
    const timer = setTimeout(() => {
      outgoing.destroy(new Error("webhook delivery timed out"));
      finish(null);
    }, req.timeoutMs);
    outgoing.on("response", (res) => {
      const status = res.statusCode ?? null;
      res.on("end", () => {
        finish(status);
        outgoing.destroy();
      });
      res.on("error", () => finish(null));
      res.on("close", () => finish(null));
      res.resume();
    });
    outgoing.on("error", () => finish(null));
    outgoing.on("close", () => finish(null));
    outgoing.end(payload);
  });
}
