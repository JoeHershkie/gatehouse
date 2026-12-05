import { newId } from "../../shared/ids.ts";
import { many, withTx, type Pool } from "../../shared/db.ts";
import type { AppContext, Worker } from "../../shared/route.ts";
import { DELIVERY_TIMEOUT_MS, postPinned } from "./send.ts";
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
    leaseSeconds: 30,
  };
}

export function retryDelaySeconds(baseSeconds: number, attempt: number): number {
  return baseSeconds * 2 ** (attempt - 1);
}

export function claimDue(db: Pool, limit: number, leaseSeconds: number): Promise<ClaimedDelivery[]> {
  return many<ClaimedDelivery>(
    db,
    `WITH due AS (
       SELECT id FROM webhook_deliveries
        WHERE state = 'pending' AND next_attempt_at <= now() AND (locked_until IS NULL OR locked_until <= now())
        ORDER BY next_attempt_at, seq
        LIMIT $1
        FOR NO KEY UPDATE SKIP LOCKED)
     UPDATE webhook_deliveries d SET locked_until = now() + make_interval(secs => $2)
       FROM due, webhooks w
      WHERE d.id = due.id AND w.id = d.webhook_id
     RETURNING d.id, d.webhook_id, d.attempts, d.payload, w.url, w.secret`,
    [limit, leaseSeconds],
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
  const delivered = status !== null && status >= 200 && status < 300;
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

export async function deliverDue(db: Pool, opts: DeliveryOptions, limit = 100): Promise<number> {
  const claimed = await claimDue(db, limit, opts.leaseSeconds);
  await Promise.all(claimed.map((c) => attemptDelivery(db, c, opts)));
  return claimed.length;
}

function report(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${JSON.stringify({ level: 50, time: Date.now(), msg: "webhook worker error", err: message })}\n`);
}

export function startDeliveryWorker(db: Pool, opts: WorkerOptions): Worker {
  let stopped = false;
  let wake: (() => void) | null = null;
  const inFlight = new Set<Promise<void>>();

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
      for (const c of claimed) {
        const job: Promise<void> = attemptDelivery(db, c, opts)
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
