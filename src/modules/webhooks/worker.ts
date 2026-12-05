import { newId } from "../../shared/ids.ts";
import { many, withTx, type Pool } from "../../shared/db.ts";
import type { AppContext, Worker } from "../../shared/route.ts";
import { DELIVERY_TIMEOUT_MS, isDelivered, postPinned } from "./send.ts";
import { signedHeaders } from "./signature.ts";
import { checkTarget, parseWebhookUrl, systemResolver, type Resolver } from "./target.ts";

export const MAX_ATTEMPTS = 5;

export interface DeliveryOptions {
  allowedHosts: ReadonlySet<string>;
  retryBaseSeconds: number;
  resolve: Resolver;
  timeoutMs: number;
  leaseSeconds: number;
}

export interface WorkerOptions extends DeliveryOptions {
  concurrency: number;
  pollMs: number;
}

interface ClaimedDelivery {
  id: string;
  seq: number;
  webhook_id: string;
  attempts: number;
  payload: unknown;
  url: string;
  secret: string;
}

export function deliveryOptions(ctx: AppContext): DeliveryOptions {
  return {
    allowedHosts: ctx.config.webhookAllowedHosts,
    retryBaseSeconds: ctx.config.webhookRetryBaseSeconds,
    resolve: systemResolver,
    timeoutMs: DELIVERY_TIMEOUT_MS,
    leaseSeconds: 20,
  };
}

export function retryDelaySeconds(baseSeconds: number, attempt: number): number {
  return baseSeconds * 2 ** (attempt - 1);
}

export const CHAIN_SENDS = 10;

export interface After {
  webhookId: string;
  seq: number;
}

export function claimDue(db: Pool, webhooks: number, leaseSeconds: number, after: After | null = null): Promise<ClaimedDelivery[]> {
  return many<ClaimedDelivery>(
    db,
    `WITH heads AS (
       SELECT DISTINCT ON (d.webhook_id) d.id, d.next_attempt_at, d.seq FROM webhook_deliveries d
        WHERE d.state = 'pending' AND d.next_attempt_at <= now() AND (d.locked_until IS NULL OR d.locked_until <= now())
          AND ($3::text IS NULL OR (d.webhook_id = $3 AND d.seq > $4))
          AND NOT EXISTS (
            SELECT 1 FROM webhook_deliveries busy
             WHERE busy.webhook_id = d.webhook_id AND busy.state = 'pending' AND busy.locked_until > now())
        ORDER BY d.webhook_id, d.seq),
     picked AS (SELECT id FROM heads ORDER BY next_attempt_at, seq LIMIT $1),
     due AS (
       SELECT d.id FROM webhook_deliveries d
        WHERE d.id IN (SELECT id FROM picked) AND d.state = 'pending' AND (d.locked_until IS NULL OR d.locked_until <= now())
        FOR NO KEY UPDATE SKIP LOCKED)
     UPDATE webhook_deliveries d SET locked_until = now() + make_interval(secs => $2)
       FROM due, webhooks w
      WHERE d.id = due.id AND w.id = d.webhook_id
     RETURNING d.id, d.seq, d.webhook_id, d.attempts, d.payload, w.url, w.secret`,
    [webhooks, leaseSeconds, after?.webhookId ?? null, after?.seq ?? 0],
  );
}

async function send(claimed: ClaimedDelivery, opts: DeliveryOptions): Promise<number | null> {
  const url = parseWebhookUrl(claimed.url);
  if (!url) return null;
  const target = await checkTarget(url, opts.allowedHosts, opts.resolve);
  if (!target.ok) return null;
  const body = JSON.stringify(claimed.payload);
  const timestamp = Math.floor(Date.now() / 1000);
  return postPinned({ url, address: target.address, headers: signedHeaders(claimed.secret, timestamp, body), body, timeoutMs: opts.timeoutMs });
}

export async function attemptDelivery(db: Pool, claimed: ClaimedDelivery, opts: DeliveryOptions): Promise<void> {
  const attempt = claimed.attempts + 1;
  const startedAt = new Date();
  const status = await send(claimed, opts);
  const delivered = isDelivered(status);
  const state = delivered ? "delivered" : attempt >= MAX_ATTEMPTS ? "failed" : "pending";
  await withTx(db, async (tx) => {
    const updated = await tx.query(
      `UPDATE webhook_deliveries
          SET attempts = $2, state = $3, locked_until = NULL,
              next_attempt_at = CASE WHEN $3 = 'pending' THEN now() + make_interval(secs => $4) ELSE next_attempt_at END
        WHERE id = $1 AND attempts = $5`,
      [claimed.id, attempt, state, retryDelaySeconds(opts.retryBaseSeconds, attempt), claimed.attempts],
    );
    if (updated.rowCount !== 1) return;
    await tx.query(
      "INSERT INTO webhook_attempts (id, delivery_id, webhook_id, attempt, status_code, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [newId(), claimed.id, claimed.webhook_id, attempt, status, startedAt],
    );
  });
}

export async function deliverInOrder(db: Pool, first: ClaimedDelivery, opts: DeliveryOptions, maxSends: number, stopped: () => boolean = () => false): Promise<number> {
  let next: ClaimedDelivery | undefined = first;
  let sent = 0;
  while (next) {
    await attemptDelivery(db, next, opts);
    sent += 1;
    if (sent >= maxSends || stopped()) break;
    [next] = await claimDue(db, 1, opts.leaseSeconds, { webhookId: next.webhook_id, seq: next.seq });
  }
  return sent;
}

export async function deliverDue(db: Pool, opts: DeliveryOptions, webhooks = 100): Promise<number> {
  const heads = await claimDue(db, webhooks, opts.leaseSeconds);
  const sent = await Promise.all(heads.map((head) => deliverInOrder(db, head, opts, Number.POSITIVE_INFINITY)));
  return sent.reduce((a, b) => a + b, 0);
}

function report(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${JSON.stringify({ level: 50, time: Date.now(), msg: "webhook worker error", err: message })}\n`);
}

export function startDeliveryWorker(db: Pool, opts: WorkerOptions): Worker {
  let stopped = false;
  let wake: (() => void) | null = null;
  const inFlight = new Set<Promise<unknown>>();

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = null;
        resolve();
      }
      wake = done;
    });

  const loop = async () => {
    while (!stopped) {
      const free = opts.concurrency - inFlight.size;
      let claimed: ClaimedDelivery[] = [];
      if (free > 0) {
        try {
          claimed = await claimDue(db, free, opts.leaseSeconds);
        } catch (err) {
          report(err);
        }
      }
      for (const head of claimed) {
        const job: Promise<unknown> = deliverInOrder(db, head, opts, CHAIN_SENDS, () => stopped)
          .catch(report)
          .finally(() => {
            inFlight.delete(job);
            wake?.();
          });
        inFlight.add(job);
      }
      if (!stopped && (claimed.length < free || inFlight.size >= opts.concurrency)) await pause(opts.pollMs);
    }
  };

  const running = loop();
  return {
    async stop() {
      stopped = true;
      wake?.();
      await running;
      await Promise.allSettled([...inFlight]);
    },
  };
}
