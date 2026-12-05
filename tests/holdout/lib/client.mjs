import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const BASE_URL = (
  process.env.BASE_URL ||
  process.env.CONFORMANCE_BASE_URL ||
  'http://localhost:8080'
).replace(/\/+$/, '');

function parseOptionalNumber(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export const ENV = {
  ORDER_HOLD_SECONDS: parseOptionalNumber(process.env.ORDER_HOLD_SECONDS),
  EFFECTIVE_ORDER_HOLD_SECONDS: parseOptionalNumber(process.env.ORDER_HOLD_SECONDS) ?? 600,
  WEBHOOK_RETRY_BASE_SECONDS: parseOptionalNumber(process.env.WEBHOOK_RETRY_BASE_SECONDS) ?? 2,
  WEBHOOK_ALLOWED_HOSTS: (process.env.WEBHOOK_ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  WEBHOOK_RECEIVER_HOST: (process.env.WEBHOOK_RECEIVER_HOST || '').trim() || null,
  RUN_PERF_TESTS: process.env.RUN_PERF_TESTS === '1' || process.env.RUN_PERF_TESTS === 'true',
};

export const CAN_RUN_EXPIRY =
  ENV.ORDER_HOLD_SECONDS !== null && ENV.ORDER_HOLD_SECONDS > 0 && ENV.ORDER_HOLD_SECONDS <= 30;

export const CAN_RUN_WEBHOOK_DELIVERY = Boolean(ENV.WEBHOOK_RECEIVER_HOST);

let seq = 0;
export function uid(prefix = 't') {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}-${crypto.randomBytes(4).toString('hex')}`;
}

export function uniqueEmail(prefix = 'user') {
  return `${uid(prefix)}@example.test`;
}

export function uniqueSlug(prefix = 'org') {
  const raw = `${prefix}-${crypto.randomBytes(6).toString('hex')}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return raw.slice(0, 38);
}

export function uniqueKey(prefix = 'idem') {
  return `${prefix}-${crypto.randomUUID()}`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const VALID_CARD = '4242424242424242';
export const DECLINED_CARD = '4000000000000002';

export async function api(method, path, opts = {}) {
  const {
    token,
    body,
    rawBody,
    headers = {},
    contentType,
    formData,
    timeoutMs = 25000,
    absoluteUrl,
  } = opts;

  const url = absoluteUrl || (path.startsWith('http://') || path.startsWith('https://') ? path : `${BASE_URL}${path}`);
  const reqHeaders = { ...headers };
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }

  let fetchBody;
  if (formData !== undefined) {
    fetchBody = formData;
  } else if (rawBody !== undefined) {
    fetchBody = rawBody;
    if (contentType) reqHeaders['Content-Type'] = contentType;
  } else if (body !== undefined) {
    fetchBody = JSON.stringify(body);
    reqHeaders['Content-Type'] = contentType || 'application/json';
  } else if (contentType) {
    reqHeaders['Content-Type'] = contentType;
  }

  const start = performance.now();
  const res = await fetch(url, {
    method,
    headers: reqHeaders,
    body: fetchBody,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const ms = performance.now() - start;
  const ab = await res.arrayBuffer();
  const buffer = Buffer.from(ab);
  const text = buffer.toString('utf8');
  let json = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, headers: res.headers, text, json, buffer, ms };
}

export function assertJsonContentType(res, label = 'response') {
  const ct = res.headers.get('content-type') || '';
  assert.match(ct, /application\/json/i, `${label} Content-Type must be application/json, got: ${ct}`);
}

export function assertError(res, expectedStatus, expectedCode) {
  assert.equal(
    res.status,
    expectedStatus,
    `Expected HTTP ${expectedStatus} (${expectedCode || 'any'}), got ${res.status}: ${res.text.slice(0, 300)}`,
  );
  assertJsonContentType(res, `error ${expectedStatus}`);
  assert.ok(res.json && typeof res.json === 'object', `Error response must be JSON object: ${res.text.slice(0, 300)}`);
  assert.ok(res.json.error && typeof res.json.error === 'object', `Error response missing "error" object: ${res.text.slice(0, 300)}`);
  assert.equal(typeof res.json.error.code, 'string', `error.code must be a string: ${res.text.slice(0, 300)}`);
  assert.ok(res.json.error.code.length > 0, 'error.code must be non-empty');
  assert.equal(typeof res.json.error.message, 'string', `error.message must be a string: ${res.text.slice(0, 300)}`);
  assert.ok(res.json.error.message.length > 0, 'error.message must be non-empty');
  if (expectedCode !== undefined) {
    assert.equal(
      res.json.error.code,
      expectedCode,
      `Expected error.code="${expectedCode}", got "${res.json.error.code}" (message: ${res.json.error.message})`,
    );
  }
}

export function assertIsoUtcZ(val, label = 'timestamp') {
  assert.equal(typeof val, 'string', `${label} must be a string, got ${typeof val}: ${JSON.stringify(val)}`);
  assert.match(
    val,
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/,
    `${label} must be UTC ISO 8601 ending in Z, got: ${val}`,
  );
  assert.ok(!Number.isNaN(Date.parse(val)), `${label} must be a valid date: ${val}`);
}

export function assertOpaqueId(id, label = 'id') {
  assert.equal(typeof id, 'string', `${label} must be a string, got ${typeof id}`);
  assert.ok(id.length >= 8, `${label} looks too short to be unguessable/opaque: "${id}"`);
  assert.ok(!/^\d+$/.test(id), `${label} must not be a plain sequential integer: "${id}"`);
}

export function assertNoSecretsInUser(user, secretValues = []) {
  assert.ok(user && typeof user === 'object', 'user must be an object');
  const keys = Object.keys(user);
  for (const k of keys) {
    assert.ok(
      !/pass|hash|token|secret/i.test(k),
      `user object must not expose sensitive key "${k}"`,
    );
  }
  const serialized = JSON.stringify(user);
  for (const s of secretValues) {
    if (s) {
      assert.ok(!serialized.includes(s), 'user object must not contain password or token value');
    }
  }
}

export function extractOrgFromListItem(item) {
  assert.ok(item && typeof item === 'object', 'org list item must be object');
  if (item.org && typeof item.org === 'object') {
    return { org: item.org, role: item.role };
  }
  return { org: item, role: item.role };
}

export function holderEmailOf(t) {
  return t.holder_email ?? t.email;
}

export function holderNameOf(t) {
  return t.holder_name ?? t.name;
}

// --- Fixtures ---

export async function registerUser(overrides = {}) {
  const email = overrides.email ?? uniqueEmail('usr');
  const password = overrides.password ?? 'Str0ngPass!1234';
  const name = overrides.name ?? `User ${uid('n')}`;
  const res = await api('POST', '/api/auth/register', {
    body: { email, password, name },
  });
  assert.equal(res.status, 201, `registerUser failed (${res.status}): ${res.text.slice(0, 300)}`);
  assertJsonContentType(res, 'register');
  return {
    res,
    user: res.json.user,
    token: res.json.token,
    email,
    password,
    name,
  };
}

export async function loginUser(email, password) {
  return api('POST', '/api/auth/login', { body: { email, password } });
}

export async function createOrg(token, overrides = {}) {
  const name = overrides.name ?? `Org ${uid('o')}`;
  const slug = overrides.slug ?? uniqueSlug('org');
  const res = await api('POST', '/api/orgs', {
    token,
    body: { name, slug },
  });
  assert.equal(res.status, 201, `createOrg failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, org: res.json.org, name, slug };
}

export async function addMember(ownerToken, orgId, email, role = 'staff') {
  const res = await api('POST', `/api/orgs/${orgId}/members`, {
    token: ownerToken,
    body: { email, role },
  });
  assert.equal(res.status, 201, `addMember failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, user: res.json.user, role: res.json.role };
}

export async function createEvent(token, orgId, overrides = {}) {
  const body = {
    title: overrides.title ?? `Event ${uid('ev')}`,
    description: overrides.description ?? 'Test event description',
    timezone: overrides.timezone ?? 'America/Toronto',
    starts_at_local: overrides.starts_at_local ?? '2028-06-15T18:00',
    ends_at_local: overrides.ends_at_local ?? '2028-06-15T22:00',
  };
  if (overrides.team_id !== undefined) {
    body.team_id = overrides.team_id;
  }
  if (overrides.tax_rate_bps !== undefined) {
    body.tax_rate_bps = overrides.tax_rate_bps;
  }
  const res = await api('POST', `/api/orgs/${orgId}/events`, { token, body });
  assert.equal(res.status, 201, `createEvent failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, event: res.json.event, body };
}

export async function createTeam(token, orgId, overrides = {}) {
  const body = {
    name: overrides.name ?? `Team ${uid('tm')}`,
  };
  if (overrides.parent_team_id !== undefined) {
    body.parent_team_id = overrides.parent_team_id;
  }
  const res = await api('POST', `/api/orgs/${orgId}/teams`, { token, body });
  assert.equal(res.status, 201, `createTeam failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, team: res.json.team, body };
}

export async function patchTeam(token, orgId, teamId, body) {
  const res = await api('PATCH', `/api/orgs/${orgId}/teams/${teamId}`, { token, body });
  return { res, team: res.json?.team };
}

export async function deleteTeam(token, orgId, teamId) {
  return api('DELETE', `/api/orgs/${orgId}/teams/${teamId}`, { token });
}

export async function addTeamMember(token, orgId, teamId, userId, role = 'member') {
  const res = await api('POST', `/api/orgs/${orgId}/teams/${teamId}/members`, {
    token,
    body: { user_id: userId, role },
  });
  assert.equal(res.status, 201, `addTeamMember failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, team_id: res.json.team_id, user: res.json.user, role: res.json.role };
}

export async function removeTeamMember(token, orgId, teamId, userId) {
  return api('DELETE', `/api/orgs/${orgId}/teams/${teamId}/members/${userId}`, { token });
}

export async function createTicketType(token, orgId, eventId, overrides = {}) {
  const body = {
    name: overrides.name ?? `GA ${uid('tt')}`,
    price_cents: overrides.price_cents ?? 2500,
  };
  if (overrides.seats !== undefined) {
    body.seats = overrides.seats;
    if (overrides.quantity !== undefined) body.quantity = overrides.quantity;
  } else {
    body.quantity = overrides.quantity ?? 100;
  }
  if (overrides.fee_cents !== undefined) body.fee_cents = overrides.fee_cents;
  if (overrides.max_per_order !== undefined) body.max_per_order = overrides.max_per_order;
  if (overrides.sales_start !== undefined) body.sales_start = overrides.sales_start;
  if (overrides.sales_end !== undefined) body.sales_end = overrides.sales_end;
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body });
  assert.equal(res.status, 201, `createTicketType failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, ticket_type: res.json.ticket_type, body };
}

export async function createPromoCode(token, orgId, eventId, overrides = {}) {
  const body = {
    code: overrides.code ?? `PROMO-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    discount_type: overrides.discount_type ?? 'percent',
    discount_value: overrides.discount_value ?? 10,
  };
  if (overrides.max_redemptions !== undefined) body.max_redemptions = overrides.max_redemptions;
  if (overrides.ticket_type_ids !== undefined) body.ticket_type_ids = overrides.ticket_type_ids;
  if (overrides.starts_at !== undefined) body.starts_at = overrides.starts_at;
  if (overrides.ends_at !== undefined) body.ends_at = overrides.ends_at;
  if (overrides.active !== undefined) body.active = overrides.active;
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/promo-codes`, { token, body });
  assert.equal(res.status, 201, `createPromoCode failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, promo_code: res.json.promo_code, body };
}

export async function patchPromoCode(token, orgId, eventId, promoId, body) {
  const res = await api('PATCH', `/api/orgs/${orgId}/events/${eventId}/promo-codes/${promoId}`, { token, body });
  return { res, promo_code: res.json?.promo_code };
}

export async function transferTicket(token, ticketId, toEmail) {
  const res = await api('POST', `/api/tickets/${ticketId}/transfer`, {
    token,
    body: { to_email: toEmail },
  });
  return { res, ticket: res.json?.ticket };
}

export async function getTicket(token, ticketId) {
  const res = await api('GET', `/api/tickets/${ticketId}`, { token });
  return { res, ticket: res.json?.ticket };
}

export async function getSeatMap(eventId, ttId, opts = {}) {
  const qs = opts.query ? `?${opts.query}` : '';
  return api('GET', `/api/events/${eventId}/ticket-types/${ttId}/seats${qs}`, opts);
}

export async function publishEvent(token, orgId, eventId) {
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/publish`, { token });
  assert.equal(res.status, 200, `publishEvent failed (${res.status}): ${res.text.slice(0, 300)}`);
  return { res, event: res.json.event };
}

export async function createOrder(token, eventId, items, idempotencyKey = uniqueKey('ord'), extra = {}) {
  const headers = {};
  if (idempotencyKey !== null) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  const body = { items };
  if (extra && extra.promo_code !== undefined) {
    body.promo_code = extra.promo_code;
  }
  const res = await api('POST', `/api/events/${eventId}/orders`, {
    token,
    headers,
    body,
  });
  return { res, order: res.json?.order, tickets: res.json?.tickets, idempotencyKey };
}

export async function payOrder(token, orderId, cardNumber = VALID_CARD) {
  const res = await api('POST', `/api/orders/${orderId}/pay`, {
    token,
    body: { card_number: cardNumber },
  });
  return { res, order: res.json?.order, tickets: res.json?.tickets };
}

export async function setupPublishedEvent(opts = {}) {
  const owner = opts.owner ?? (await registerUser());
  const { org } = opts.org ? { org: opts.org } : await createOrg(owner.token);
  const { event } = await createEvent(owner.token, org.id, opts.event || {});
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, opts.ticketType || {});
  const { event: published } = await publishEvent(owner.token, org.id, event.id);
  return { owner, org, event: published, ticket_type };
}

// --- RFC 4180 CSV parser ---

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  // Strip UTF-8 BOM if present
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 2;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else {
      field += ch;
      i += 1;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// --- Valid minimal PNG & JPEG generators ---

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function makeMinimalPng() {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); // width 1
  ihdr.writeUInt32BE(1, 4); // height 1
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  // Filter byte 0 + 3 RGB bytes
  const rawScanline = Buffer.from([0x00, 0xff, 0x00, 0x80]);
  const idat = zlib.deflateSync(rawScanline);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Valid 1x1 baseline JPEG image
const MINIMAL_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

export function makeMinimalJpeg() {
  return Buffer.from(MINIMAL_JPEG_BASE64, 'base64');
}

export function makeFormFile(fieldName, filename, bytes, contentType = 'application/octet-stream') {
  const fd = new FormData();
  const blob = new Blob([bytes], { type: contentType });
  fd.append(fieldName, blob, filename);
  return fd;
}
