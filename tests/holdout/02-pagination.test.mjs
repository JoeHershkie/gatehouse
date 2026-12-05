import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertError,
  createEvent,
  createOrder,
  createOrg,
  createTicketType,
  makeFormFile,
  payOrder,
  publishEvent,
  registerUser,
  uniqueSlug,
  VALID_CARD,
} from './lib/client.mjs';

let fixture = null;
async function getFixture() {
  if (!fixture) {
    const owner = await registerUser();
    const { org } = await createOrg(owner.token);
    const { event } = await createEvent(owner.token, org.id);
    const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
      name: 'Pass',
      price_cents: 500,
      quantity: 200,
      max_per_order: 10,
    });
    await publishEvent(owner.token, org.id, event.id);

    // Import 105 attendees so we can verify default limit 50 and max limit 100 (>100 capped at 100)
    const lines = ['email,name,ticket_type'];
    for (let i = 0; i < 105; i++) {
      lines.push(`att${String(i).padStart(3, '0')}@pag.test,Attendee ${String(i).padStart(3, '0')},Pass`);
    }
    const fd = makeFormFile('file', 'att.csv', Buffer.from(lines.join('\n')), 'text/csv');
    const imp = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
      token: owner.token,
      formData: fd,
    });
    assert.equal(imp.status, 200, `import failed: ${imp.text}`);
    assert.equal(imp.json.imported, 105);

    // Also create 5 events in order so we have a clean ordered list for oldest-first & cursor checks
    const eventIds = [event.id];
    for (let i = 1; i <= 4; i++) {
      const { event: ev } = await createEvent(owner.token, org.id, { title: `Pag Event ${i}` });
      await createTicketType(owner.token, org.id, ev.id, { quantity: 10 });
      await publishEvent(owner.token, org.id, ev.id);
      eventIds.push(ev.id);
    }

    fixture = { owner, org, event, ticket_type, eventIds };
  }
  return fixture;
}

async function paginateAll(path, token, limit) {
  const all = [];
  let cursor = null;
  let pages = 0;
  const seenCursors = new Set();
  while (true) {
    pages += 1;
    assert.ok(pages <= 200, `pagination loop exceeded 200 pages on ${path}`);
    const sep = path.includes('?') ? '&' : '?';
    const qs = [];
    if (limit !== undefined) qs.push(`limit=${limit}`);
    if (cursor) qs.push(`cursor=${encodeURIComponent(cursor)}`);
    const fullPath = qs.length ? `${path}${sep}${qs.join('&')}` : path;
    const res = await api('GET', fullPath, { token });
    assert.equal(res.status, 200, `GET ${fullPath} failed (${res.status}): ${res.text}`);
    assert.ok(Array.isArray(res.json.items), `items must be array on ${fullPath}`);
    assert.ok('next_cursor' in res.json, `next_cursor must be present on ${fullPath}`);
    all.push(...res.json.items);
    if (res.json.next_cursor === null) break;
    assert.equal(typeof res.json.next_cursor, 'string');
    assert.ok(!seenCursors.has(res.json.next_cursor), 'repeated cursor detected');
    seenCursors.add(res.json.next_cursor);
    cursor = res.json.next_cursor;
  }
  return { all, pages };
}

test('C-085: list endpoints accept ?limit= parameter', async () => {
  const { owner, org, event } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events?limit=2`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 2);
  const r2 = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?limit=7`, { token: owner.token });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.items.length, 7);
});

test('C-086: list endpoints default to limit 50 when omitted', async () => {
  const { owner, org, event } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 50);
  assert.equal(typeof r.json.next_cursor, 'string');
});

test('C-087: list endpoints enforce max limit of 100', async () => {
  const { owner, org, event } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?limit=100`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 100);
  assert.equal(typeof r.json.next_cursor, 'string');
});

test('C-088: list endpoints accept ?cursor= and traverse all items without duplicates or gaps', async () => {
  const { owner, org, event, ticket_type, eventIds } = await getFixture();
  // Create 3 paid orders so orders & ledger pagination are also exercised
  for (let i = 0; i < 3; i++) {
    const { res: oRes, order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    assert.equal(oRes.status, 201, `createOrder failed (${oRes.status}): ${oRes.text}`);
    const { res: pRes } = await payOrder(owner.token, order.id, VALID_CARD);
    assert.equal(pRes.status, 200, `payOrder failed (${pRes.status}): ${pRes.text}`);
  }
  const routes = [
    `/api/orgs`,
    `/api/orgs/${org.id}/members`,
    `/api/orgs/${org.id}/events`,
    `/api/events?org=${org.slug}`,
    `/api/me/orders`,
    `/api/me/tickets`,
    `/api/orgs/${org.id}/orders`,
    `/api/orgs/${org.id}/ledger`,
    `/api/orgs/${org.id}/events/${event.id}/attendees`,
  ];
  for (const route of routes) {
    const { all } = await paginateAll(route, owner.token, 2);
    const ids = all.map((x) => x.id ?? x.user?.id ?? x.org?.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate items across pages on ${route}`);
  }
  const { all: evItems } = await paginateAll(`/api/orgs/${org.id}/events`, owner.token, 2);
  assert.deepEqual(evItems.map((e) => e.id), eventIds);
  const { all: attItems } = await paginateAll(`/api/orgs/${org.id}/events/${event.id}/attendees`, owner.token, 40);
  assert.equal(attItems.length, 108); // 105 imported + 3 bought
});

test('C-089: paginated list responses return items array', async () => {
  const { owner, org } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.items));
});

test('C-090: next_cursor is a non-empty string when more items remain', async () => {
  const { owner, org } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events?limit=2`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(typeof r.json.next_cursor, 'string');
  assert.ok(r.json.next_cursor.length > 0);
});

test('C-091: next_cursor is null on the last page', async () => {
  const { owner, org } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events?limit=50`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 5);
  assert.equal(r.json.next_cursor, null);

  // Also when exact multiple of limit: 5 items with limit=5 -> next_cursor must be null (or second page empty with null, spec says "next_cursor null on the last page")
  const rExact = await api('GET', `/api/orgs/${org.id}/events?limit=5`, { token: owner.token });
  assert.equal(rExact.status, 200);
  assert.equal(rExact.json.items.length, 5);
  assert.equal(rExact.json.next_cursor, null);
});

test('C-092: list endpoints return items oldest first', async () => {
  const { owner, org, eventIds } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events?limit=50`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((e) => e.id), eventIds);

  const pub = await api('GET', `/api/events?org=${org.slug}&limit=50`);
  assert.equal(pub.status, 200);
  assert.deepEqual(pub.json.items.map((e) => e.id), eventIds);
});

test('C-093: limit over 100 is treated as 100', async () => {
  const { owner, org, event } = await getFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?limit=101`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 100);
  assert.equal(typeof r.json.next_cursor, 'string');

  const rBig = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?limit=9999`, { token: owner.token });
  assert.equal(rBig.status, 200);
  assert.equal(rBig.json.items.length, 100);
});

test('C-094: limit under 1 or non-integer returns 400 validation_error', async () => {
  const { owner, org } = await getFixture();
  for (const bad of ['0', '-1', '-100', 'abc', '1.5']) {
    const r = await api('GET', `/api/orgs/${org.id}/events?limit=${encodeURIComponent(bad)}`, { token: owner.token });
    assertError(r, 400, 'validation_error');
  }
  const rPub = await api('GET', '/api/events?limit=0');
  assertError(rPub, 400, 'validation_error');
});

test('C-095: forged, tampered, or cross-endpoint cursor returns 400 validation_error', async () => {
  const { owner, org, event } = await getFixture();
  const rForged = await api('GET', `/api/orgs/${org.id}/events?cursor=not-issued-by-server`, { token: owner.token });
  assertError(rForged, 400, 'validation_error');

  const rEmpty = await api('GET', `/api/orgs/${org.id}/events?cursor=eyJpZCI6IjEifQ==`, { token: owner.token });
  assertError(rEmpty, 400, 'validation_error');

  // Obtain a real cursor and tamper with it
  const p1 = await api('GET', `/api/orgs/${org.id}/events?limit=2`, { token: owner.token });
  assert.equal(p1.status, 200);
  const realCursor = p1.json.next_cursor;
  assert.ok(realCursor);
  const lastChar = realCursor.slice(-1);
  const tampered = realCursor.slice(0, -1) + (lastChar === 'a' ? 'b' : 'a');
  const rTampered = await api('GET', `/api/orgs/${org.id}/events?cursor=${encodeURIComponent(tampered)}`, {
    token: owner.token,
  });
  assertError(rTampered, 400, 'validation_error');

  // Use an events cursor on the attendees list -> 400
  const rCross = await api(
    'GET',
    `/api/orgs/${org.id}/events/${event.id}/attendees?cursor=${encodeURIComponent(realCursor)}`,
    { token: owner.token },
  );
  assertError(rCross, 400, 'validation_error');
});
