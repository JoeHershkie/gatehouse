// Shared k6 helpers for the Gatehouse load and race gates. Everything goes through the public API
// (docs/spec/contract.md), so the scripts work against any build that keeps the contract.
// Not a gate itself: gate.sh runs only gates/load/*.js, and this file lives one level down.
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

export const BASE = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
export const API = `${BASE}/api`;
export const GOOD_CARD = '4242424242424242';
export const DECLINED_CARD = '4000000000000002';
export const FUTURE_START = '2031-06-01T18:00';
export const FUTURE_END = '2031-06-01T23:00';

export const roundsChecked = new Counter('rounds_checked');

// Every race script fails if a round could not even be set up, if any reply was a 5xx,
// if an invariant broke, or if no round reached its invariant check at all
// (k6 passes a rate threshold that saw no samples).
export function raceThresholds(minRounds) {
  return {
    'checks{gate:setup}': ['rate==1'],
    'checks{gate:no5xx}': ['rate==1'],
    'checks{gate:invariant}': ['rate==1'],
    rounds_checked: [`count>=${minRounds}`],
  };
}

export class SetupError extends Error {}

export function uid() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function headers(token, extra) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return Object.assign(h, extra || {});
}

const ANY_STATUS = http.expectedStatuses({ min: 100, max: 599 });

// One request description, usable both with send() and inside http.batch().
export function rq(method, path, body, token, opts) {
  const o = opts || {};
  const params = { headers: headers(token, o.headers), tags: Object.assign({ name: o.name || `${method} ${path}` }, o.tags || {}) };
  if (o.expect) params.responseCallback = http.expectedStatuses(...o.expect);
  else params.responseCallback = ANY_STATUS;
  return {
    method,
    url: `${API}${path}`,
    body: body === undefined || body === null ? null : JSON.stringify(body),
    params,
  };
}

export function send(r) {
  return http.request(r.method, r.url, r.body, r.params);
}

export function batch(reqs) {
  return reqs.length ? http.batch(reqs) : [];
}

export function json(res) {
  try {
    return JSON.parse(res.body);
  } catch (_e) {
    return null;
  }
}

export function errorCode(res) {
  const b = json(res);
  return b && b.error ? b.error.code : undefined;
}

// A setup step: must answer with one of the wanted statuses, or the round is abandoned as a setup failure.
export function must(res, wanted, what) {
  const ok = Array.isArray(wanted) ? wanted.includes(res.status) : res.status === wanted;
  if (!ok) throw new SetupError(`${what}: expected ${wanted}, got ${res.status} ${String(res.body).slice(0, 300)}`);
  return json(res);
}

export function noServerErrors(replies) {
  const bad = replies.filter((r) => r.status >= 500 || r.status === 0);
  check(replies, { 'no 5xx or dropped connection': () => bad.length === 0 }, { gate: 'no5xx' });
  if (bad.length) console.error(`${bad.length} 5xx/transport replies, first: ${bad[0].status} ${bad[0].request.method} ${bad[0].request.url} ${String(bad[0].body).slice(0, 200)}`);
}

// Records each named invariant as a check tagged gate:invariant and logs the ones that broke.
export function invariants(label, conds) {
  const named = {};
  for (const k of Object.keys(conds)) named[k] = () => conds[k];
  check(null, named, { gate: 'invariant' });
  const broken = Object.keys(conds).filter((k) => !conds[k]);
  if (broken.length) console.error(`[${label}] invariant broken: ${broken.join(' | ')}`);
  roundsChecked.add(1);
}

// Runs one race round; a setup failure or a crash (say, a reply without the expected body) is recorded
// and fails the gate without killing the VU.
export function round(label, fn) {
  try {
    fn();
    check(null, { 'round set up': () => true }, { gate: 'setup' });
  } catch (e) {
    check(null, { 'round set up': () => false }, { gate: 'setup' });
    console.error(`[${label}] ${e instanceof SetupError ? 'setup failed' : 'round crashed'}: ${e && e.message}`);
  }
}

export function register(prefix) {
  const email = `${prefix || 'gate'}-${uid()}@example.com`;
  const password = `gate-${uid()}-Pw`;
  const res = send(rq('POST', '/auth/register', { email, password, name: `Gate ${prefix || 'user'}` }, null, { name: 'register' }));
  const b = must(res, 201, 'register');
  if (!b.token || !b.user || !b.user.id) throw new SetupError(`register: no token or user in ${res.body}`);
  return { token: b.token, id: b.user.id, email: b.user.email, password };
}

export function createOrg(owner) {
  const slug = `g-${uid()}`.slice(0, 40);
  const b = must(send(rq('POST', '/orgs', { name: `Gate ${slug}`, slug }, owner.token, { name: 'create org' })), 201, 'create org');
  return b.org;
}

export function addMember(owner, orgId, member, role) {
  must(send(rq('POST', `/orgs/${orgId}/members`, { email: member.email, role }, owner.token, { name: 'add member' })), 201, 'add member');
}

// Creates and publishes an event with the given ticket types (each { name, price_cents, quantity, max_per_order },
// or seats instead of quantity, and fee_cents); eventExtra adds event fields such as tax_rate_bps.
export function publishedEvent(owner, orgId, types, eventExtra) {
  const ev = must(
    send(rq('POST', `/orgs/${orgId}/events`, Object.assign({
      title: `Gate event ${uid()}`,
      description: 'Created by the load gate',
      timezone: 'UTC',
      starts_at_local: FUTURE_START,
      ends_at_local: FUTURE_END,
    }, eventExtra || {}), owner.token, { name: 'create event' })),
    201,
    'create event',
  ).event;
  const tts = types.map((t, i) =>
    must(
      send(rq('POST', `/orgs/${orgId}/events/${ev.id}/ticket-types`, Object.assign({ name: `Type ${i}` }, t), owner.token, { name: 'create ticket type' })),
      201,
      'create ticket type',
    ).ticket_type,
  );
  must(send(rq('POST', `/orgs/${orgId}/events/${ev.id}/publish`, null, owner.token, { name: 'publish' })), 200, 'publish');
  return { event: ev, types: tts };
}

export function orderReq(buyer, eventId, items, key, promoCode) {
  const body = promoCode === undefined ? { items } : { items, promo_code: promoCode };
  return rq('POST', `/events/${eventId}/orders`, body, buyer.token, {
    headers: { 'Idempotency-Key': key || `k-${uid()}` },
    name: 'create order',
  });
}

export function refundReq(owner, orgId, orderId, ticketIds, key) {
  return rq('POST', `/orgs/${orgId}/orders/${orderId}/refunds`, { ticket_ids: ticketIds }, owner.token, {
    headers: { 'Idempotency-Key': key || `rf-${uid()}` }, name: 'refund',
  });
}

export function checkInReq(scanner, orgId, eventId, code) {
  return rq('POST', `/orgs/${orgId}/events/${eventId}/check-in`, { code }, scanner.token, { name: 'check-in' });
}

export function transferReq(holder, ticketId, toEmail) {
  return rq('POST', `/tickets/${ticketId}/transfer`, { to_email: toEmail }, holder.token, { name: 'transfer' });
}

// Creates a promo code on an event (body as in SPEC.md Addendum B: code, discount_type, discount_value, ...).
export function createPromo(owner, orgId, eventId, body) {
  const b = must(send(rq('POST', `/orgs/${orgId}/events/${eventId}/promo-codes`, body, owner.token, { name: 'create promo code' })), 201, 'create promo code');
  if (!b.promo_code || !b.promo_code.id) throw new SetupError(`create promo code: no promo_code in ${JSON.stringify(b)}`);
  return b.promo_code;
}

export function promoById(owner, orgId, eventId, promoId) {
  const found = listAll(owner.token, `/orgs/${orgId}/events/${eventId}/promo-codes`, 'list promo codes').items.filter((p) => p.id === promoId);
  if (found.length !== 1) throw new SetupError(`promo code ${promoId}: listed ${found.length} times`);
  return found[0];
}

export function payReq(buyer, orderId, card) {
  return rq('POST', `/orders/${orderId}/pay`, { card_number: card || GOOD_CARD }, buyer.token, { name: 'pay order' });
}

// Remaining per ticket type id, from the member view of the event (works for any status).
export function remainingByType(owner, orgId, eventId) {
  const b = must(send(rq('GET', `/orgs/${orgId}/events/${eventId}`, null, owner.token, { name: 'event detail (member)' })), 200, 'event detail');
  const out = {};
  for (const t of b.ticket_types || []) out[t.id] = t.remaining;
  return out;
}

// Follows next_cursor to the end of a list and returns every item (and the last page's body).
export function listAll(token, path, name) {
  const items = [];
  let cursor = null;
  let last = null;
  for (let page = 0; page < 1000; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    last = must(send(rq('GET', url, null, token, { name: name || `list ${path}` })), 200, `list ${path}`);
    if (!last || !Array.isArray(last.items)) throw new SetupError(`list ${path}: no items array`);
    items.push(...last.items);
    cursor = last.next_cursor;
    if (!cursor) return { items, last };
  }
  throw new SetupError(`list ${path}: more than 1000 pages`);
}

export function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function randInt(lo, hi) {
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}
