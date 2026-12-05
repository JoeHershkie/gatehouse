import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { world } from "../lib/fixtures.ts";
import { RETRY_BASE_S, at, createHook, paidFor, quiet, waitAt, waitDeliveries } from "../lib/hooks.ts";
import { pathOf, startReceiver, WEBHOOKS_SKIP } from "../lib/webhooks.ts";

const ATTEMPTS = 5;
const schedule = Array.from({ length: ATTEMPTS - 1 }, (_, i) => RETRY_BASE_S * 2 ** i);
const total = schedule.reduce((a, b) => a + b, 0);

describe("webhook retry schedule", () => {
  test(
    "C-519 C-520 C-030 C-031 a receiver that always fails gets exactly 5 attempts spaced base x 2^(attempt-1) apart",
    { skip: WEBHOOKS_SKIP, timeout: (total + RETRY_BASE_S * 16 + 90) * 1000 },
    async () => {
      if (process.env.WEBHOOK_RETRY_BASE_SECONDS === undefined) assert.equal(RETRY_BASE_S, 2, "the default base is 2 seconds");
      const w = await world();
      const rx = await startReceiver();
      try {
        const url = rx.url();
        const path = pathOf(url);
        rx.onPath(path, (_d, _n, res) => res.writeHead(500).end("nope"));
        const { webhook } = await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
        await paidFor(w);
        const got = await waitAt(rx, path, ATTEMPTS, undefined, (total + 30) * 1000);
        await quiet((RETRY_BASE_S * 2 ** (ATTEMPTS - 1) + 5) * 1000);
        const all = at(rx, path);
        assert.equal(all.length, ATTEMPTS, `expected ${ATTEMPTS} attempts in total, got ${all.length}`);
        assert.equal(new Set(all.map((d) => d.body.id)).size, 1, "every retry carries the same payload id");
        for (let i = 1; i < ATTEMPTS; i++) {
          const prev = got[i - 1];
          const cur = got[i];
          assert.ok(prev && cur);
          const gap = (cur.at - prev.at) / 1000;
          const want = schedule[i - 1] ?? 0;
          assert.ok(gap >= want - 0.2 && gap <= want + 3, `wait after attempt ${i} was ${gap.toFixed(2)} s, expected ${want} s`);
        }
        const items = await waitDeliveries(w.owner.token, w.org.id, webhook.id, "five recorded attempts", (d) => d.length >= ATTEMPTS);
        assert.equal(items.length, ATTEMPTS);
        for (const d of items) assert.equal(d.status_code, 500);
      } finally {
        await rx.close();
      }
    },
  );

  test(
    "C-519 C-520 a receiver that recovers stops the retries at its first success",
    { skip: WEBHOOKS_SKIP, timeout: (total + 90) * 1000 },
    async () => {
      const w = await world();
      const rx = await startReceiver();
      try {
        const url = rx.url();
        const path = pathOf(url);
        rx.onPath(path, (_d, n, res) => res.writeHead(n < 3 ? 500 : 200).end());
        await createHook(w.owner.token, w.org.id, url, ["order.paid"]);
        await paidFor(w);
        const got = await waitAt(rx, path, 3, undefined, (total + 30) * 1000);
        const first = got[0];
        const third = got[2];
        assert.ok(first && third);
        const elapsed = (third.at - first.at) / 1000;
        const want = (schedule[0] ?? 0) + (schedule[1] ?? 0);
        assert.ok(elapsed >= want - 0.4 && elapsed <= want + 6, `third attempt came ${elapsed.toFixed(2)} s after the first, expected ${want} s`);
        await quiet(((schedule[2] ?? 0) + (schedule[3] ?? 0) + 3) * 1000);
        assert.equal(at(rx, path).length, 3, "attempts continued after a success");
      } finally {
        await rx.close();
      }
    },
  );
});
