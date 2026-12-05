// Race gate: promo code redemptions under concurrency (SPEC.md Addendum B "Using a code").
// Each round, on a fresh event with a fee and a tax rate:
//   phase 1, one batch: USERS buyers each order with code CAPPED (max_redemptions K, sent in mixed case),
//     while one more buyer sends code SOLO (unlimited) on KEYS different Idempotency-Keys plus REPLAYS
//     copies on one shared key;
//   phase 2, one batch: half the CAPPED winners cancel their order while also re-ordering with the code,
//     the other winners pay, and every phase 1 loser retries;
//   phase 3, one batch: every buyer still without a CAPPED order retries.
// Invariants: phase 1 gives exactly K orders with CAPPED (the rest 409 promo_code_exhausted) and exactly
// one SOLO order (the rest 409 promo_code_already_used, replays of the winning key the same order);
// phase 3 fills exactly the redemptions phase 2 released;
// every reply has an expected status and code, never a 5xx; at the end the code's redemptions equals
// the orders holding it (pending or paid), never above K, at most one per user; each order's money
// fields equal the per-ticket prices computed here (subtotal - discount + fees + tax = total).
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, publishedEvent, orderReq,
  payReq, rq, send, must, batch, json, errorCode, listAll, uid, shuffle, randInt, createPromo, promoById, SetupError,
} from './lib/api.js';
import { priceTicket, sum } from './lib/money.js';

const PRICE = 2000;
const FEE = 75;
const BPS = 1250;
const USERS = 16;
const K = 5;
const KEYS = 10;
const REPLAYS = 4;
const ROUNDS = 8;
const LIVE = ['pending', 'paid', 'partially_refunded', 'refunded'];

export const options = {
  batch: USERS + KEYS + REPLAYS, batchPerHost: USERS + KEYS + REPLAYS,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 2, iterations: ROUNDS, maxDuration: '240s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  const buyers = [];
  for (let i = 0; i < USERS; i++) buyers.push(register(`promo-buyer${i}`));
  return { owner: register('promo-owner'), solo: register('promo-solo'), buyers };
}

function mixedCase(s) {
  return s.split('').map((c) => (Math.random() < 0.5 ? c.toLowerCase() : c)).join('');
}

function is(r, status, code) {
  return r.status === status && (code === undefined || errorCode(r) === code);
}

export default function (ctx) {
  round('promo', () => {
    const { owner, solo, buyers } = ctx;
    const org = createOrg(owner);
    const { event, types } = publishedEvent(owner, org.id, [{ price_cents: PRICE, fee_cents: FEE, quantity: 500, max_per_order: 10 }], { tax_rate_bps: BPS });
    const tt = types[0];
    const tag = uid().slice(-8).toUpperCase();
    const capped = createPromo(owner, org.id, event.id, { code: `CAP-${tag}`, discount_type: 'percent', discount_value: 15, max_redemptions: K });
    const soloCode = createPromo(owner, org.id, event.id, { code: `SOLO-${tag}`, discount_type: 'amount', discount_value: 350 });
    if (capped.code !== `CAP-${tag}` || capped.redemptions !== 0 || capped.max_redemptions !== K) throw new SetupError(`capped code created as ${JSON.stringify(capped)}`);
    const qty = {};

    // Phase 1.
    const sends = buyers.map((b) => {
      qty[b.id] = randInt(1, 3);
      return { kind: 'capped', buyer: b, r: orderReq(b, event.id, [{ ticket_type_id: tt.id, quantity: qty[b.id] }], `pc-${uid()}`, mixedCase(capped.code)) };
    });
    const shared = `ps-${uid()}`;
    for (let i = 0; i < KEYS + REPLAYS; i++) {
      const key = i < KEYS ? `ps-${uid()}` : shared;
      sends.push({ kind: 'solo', key, r: orderReq(solo, event.id, [{ ticket_type_id: tt.id, quantity: 2 }], key, mixedCase(soloCode.code)) });
    }
    shuffle(sends);
    const replies1 = batch(sends.map((s) => s.r));
    noServerErrors(replies1);

    const cappedWins = [];
    const cappedLosers = [];
    let wrong1 = 0;
    const soloOrders = new Set();
    const sharedReplies = [];
    replies1.forEach((r, i) => {
      const s = sends[i];
      if (s.kind === 'capped') {
        if (r.status === 201) cappedWins.push({ buyer: s.buyer, order: json(r).order });
        else if (is(r, 409, 'promo_code_exhausted')) cappedLosers.push(s.buyer);
        else wrong1++;
      } else {
        if (r.status === 201) soloOrders.add(json(r).order.id);
        else if (!is(r, 409, 'promo_code_already_used')) wrong1++;
        if (s.key === shared) sharedReplies.push(r);
      }
    });
    // Replays of the shared key all answer alike: the same order, or all the same refusal.
    const sharedAlike = sharedReplies.every((r) => r.status === sharedReplies[0].status && (r.status !== 201 || json(r).order.id === json(sharedReplies[0]).order.id));

    // Phase 2: cancels race their own re-orders; winners pay; losers retry.
    const sends2 = [];
    cappedWins.forEach((w, i) => {
      if (i % 2 === 0) {
        sends2.push({ kind: 'cancel', buyer: w.buyer, order: w.order.id, r: rq('POST', `/orders/${w.order.id}/cancel`, null, w.buyer.token, { name: 'cancel order' }) });
        sends2.push({ kind: 'reorder', buyer: w.buyer, r: orderReq(w.buyer, event.id, [{ ticket_type_id: tt.id, quantity: qty[w.buyer.id] }], `pr-${uid()}`, capped.code) });
      } else {
        sends2.push({ kind: 'pay', buyer: w.buyer, order: w.order.id, r: payReq(w.buyer, w.order.id) });
      }
    });
    for (const b of cappedLosers) sends2.push({ kind: 'retry', buyer: b, r: orderReq(b, event.id, [{ ticket_type_id: tt.id, quantity: qty[b.id] }], `pr-${uid()}`, capped.code.toLowerCase()) });
    shuffle(sends2);
    const replies2 = batch(sends2.map((s) => s.r));
    noServerErrors(replies2);
    let wrong2 = 0;
    replies2.forEach((r, i) => {
      const k = sends2[i].kind;
      if (k === 'cancel' || k === 'pay') { if (r.status !== 200) wrong2++; }
      else if (!(r.status === 201 || is(r, 409, 'promo_code_exhausted') || is(r, 409, 'promo_code_already_used'))) wrong2++;
    });

    // Phase 3: once the cancels have settled, every buyer still without the code retries at once, so the
    // released redemptions are taken again, up to max_redemptions and no further.
    const holders = new Set(listAll(owner.token, `/orgs/${org.id}/orders`, 'org orders').items
      .filter((o) => o.event_id === event.id && o.promo_code === capped.code && LIVE.includes(o.status)).map((o) => o.user_id));
    const retriers = buyers.filter((b) => !holders.has(b.id));
    const replies3 = batch(retriers.map((b) => orderReq(b, event.id, [{ ticket_type_id: tt.id, quantity: qty[b.id] }], `p3-${uid()}`, capped.code)));
    noServerErrors(replies3);
    const wins3 = replies3.filter((r) => r.status === 201).length;
    const wrong3 = replies3.filter((r) => !(r.status === 201 || is(r, 409, 'promo_code_exhausted'))).length;

    // The server's state now.
    const orders = listAll(owner.token, `/orgs/${org.id}/orders`, 'org orders').items.filter((o) => o.event_id === event.id);
    const holding = (code) => orders.filter((o) => o.promo_code === code && LIVE.includes(o.status));
    const cappedLive = holding(capped.code);
    const soloLive = holding(soloCode.code);
    const perUser = {};
    for (const o of cappedLive) perUser[o.user_id] = (perUser[o.user_id] || 0) + 1;
    const cappedNow = promoById(owner, org.id, event.id, capped.id);
    const soloNow = promoById(owner, org.id, event.id, soloCode.id);

    // Money: every order of the event, against prices computed here.
    let badMoney = 0;
    for (const o of orders) {
      const promo = o.promo_code === capped.code ? capped : o.promo_code === soloCode.code ? soloCode : null;
      const units = sum(o.items, (it) => it.quantity);
      const u = priceTicket(PRICE, FEE, BPS, promo);
      const ok = o.subtotal_cents === u.price_cents * units && o.discount_cents === u.discount_cents * units
        && o.fees_cents === u.fee_cents * units && o.tax_cents === u.tax_cents * units && o.total_cents === u.total_cents * units
        && o.total_cents === o.subtotal_cents - o.discount_cents + o.fees_cents + o.tax_cents;
      if (!ok) {
        if (++badMoney === 1) console.error(`[promo] order ${o.id} money ${JSON.stringify({ s: o.subtotal_cents, d: o.discount_cents, f: o.fees_cents, t: o.tax_cents, total: o.total_cents })}, expected per unit ${JSON.stringify(u)} x ${units}`);
      }
    }

    invariants('promo', {
      'every reply is an expected status and code': wrong1 === 0 && wrong2 === 0 && wrong3 === 0,
      'many users, one capped code: exactly max_redemptions orders': cappedWins.length === K && cappedLosers.length === USERS - K,
      'one user, one code, many keys: exactly one order': soloOrders.size === 1 && soloLive.length === 1,
      'replays of one key answer alike': sharedAlike,
      'redemptions = orders holding the code, never above max_redemptions': cappedNow.redemptions === cappedLive.length && cappedLive.length <= K && soloNow.redemptions === 1,
      'no user holds the code twice': Object.values(perUser).every((n) => n === 1),
      'released redemptions are taken again, up to max_redemptions': cappedLive.length === K && wins3 === K - holders.size,
      'order money = per-ticket prices, total = subtotal - discount + fees + tax': badMoney === 0,
    });
  });
}
