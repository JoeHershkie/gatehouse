import assert from "node:assert/strict";
import { api, expectOk, eventually } from "./http.ts";
import type { Page, Res } from "./http.ts";
import { order, payReq, world } from "./fixtures.ts";
import type { Delivery, OrderBody, Webhook, World, WorldOpts } from "./fixtures.ts";
import { pathOf, startReceiver } from "./webhooks.ts";
import type { Delivered, Receiver } from "./webhooks.ts";

export const EVENT_TYPES = ["order.paid", "order.refunded", "ticket.checked_in", "waitlist.promoted", "event.cancelled"];
export const RETRY_BASE_S = Number(process.env.WEBHOOK_RETRY_BASE_SECONDS ?? 2);

export function hookReq(token: string, orgId: string, url: string, events: unknown = EVENT_TYPES): Promise<Res<{ webhook: Webhook; secret: string }>> {
  return api<{ webhook: Webhook; secret: string }>("POST", `/api/orgs/${orgId}/webhooks`, { token, body: { url, events } });
}

export async function createHook(token: string, orgId: string, url: string, events: string[] = EVENT_TYPES): Promise<{ webhook: Webhook; secret: string }> {
  return expectOk(await hookReq(token, orgId, url, events), 201);
}

export interface Hooked {
  w: World;
  rx: Receiver;
  url: string;
  path: string;
  hook: Webhook;
  secret: string;
}

export async function hooked(events: string[] = EVENT_TYPES, opts: WorldOpts = {}): Promise<Hooked> {
  const w = await world(opts);
  const rx = await startReceiver();
  const url = rx.url();
  try {
    const { webhook, secret } = await createHook(w.owner.token, w.org.id, url, events);
    return { w, rx, url, path: pathOf(url), hook: webhook, secret };
  } catch (e) {
    await rx.close();
    throw e;
  }
}

export function at(rx: Receiver, path: string, type?: string): Delivered[] {
  return rx.received.filter((d) => d.path === path && (type === undefined || d.body.type === type));
}

export function waitAt(rx: Receiver, path: string, count: number, type?: string, timeoutMs = 20_000): Promise<Delivered[]> {
  return rx.waitFor(`${count} delivery(ies)${type ? ` of ${type}` : ""} at ${path}`, () => at(rx, path, type).length >= count, timeoutMs).then(() => at(rx, path, type));
}

export async function paidFor(w: World, quantity = 1): Promise<OrderBody> {
  const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity }]);
  return expectOk(await payReq(w.buyer.token, o.order.id));
}

export async function deliveries(token: string, orgId: string, hookId: string): Promise<Delivery[]> {
  return expectOk(await api<Page<Delivery>>("GET", `/api/orgs/${orgId}/webhooks/${hookId}/deliveries?limit=100`, { token })).items;
}

export function waitDeliveries(token: string, orgId: string, hookId: string, what: string, pred: (d: Delivery[]) => boolean, timeoutMs = 20_000): Promise<Delivery[]> {
  return eventually(
    what,
    async () => {
      const items = await deliveries(token, orgId, hookId);
      return pred(items) ? items : undefined;
    },
    timeoutMs,
    500,
  );
}

export function quiet(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function noCodes(raw: string, codes: (string | undefined)[]): void {
  for (const c of codes) {
    assert.ok(c, "the buyer's ticket response carries a code to compare against");
    assert.ok(!raw.includes(c), `webhook body contains a ticket code: ${raw.slice(0, 300)}`);
  }
}
