import { createHmac } from "node:crypto";
import { randomToken } from "../../shared/ids.ts";

export const TIMESTAMP_HEADER = "X-Gatehouse-Timestamp";
export const SIGNATURE_HEADER = "X-Gatehouse-Signature";

export function newWebhookSecret(): string {
  return `whsec_${randomToken(32)}`;
}

export function signatureFor(secret: string, timestamp: number, rawBody: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

export function signedHeaders(secret: string, timestamp: number, rawBody: string): Record<string, string> {
  return { [TIMESTAMP_HEADER]: String(timestamp), [SIGNATURE_HEADER]: signatureFor(secret, timestamp, rawBody) };
}
