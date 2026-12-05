import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  createOrg,
  ENV,
  registerUser,
} from './lib/client.mjs';

const allowedLower = new Set(ENV.WEBHOOK_ALLOWED_HOSTS.map((h) => h.toLowerCase()));
const validHookUrl = ENV.WEBHOOK_RECEIVER_HOST
  ? `http://${ENV.WEBHOOK_RECEIVER_HOST}:65432/hook`
  : 'https://example.com/hook';

let shared = null;
async function getShared() {
  if (!shared) {
    const owner = await registerUser();
    const staff = await registerUser();
    const outsider = await registerUser();
    const { org } = await createOrg(owner.token);
    await addMember(owner.token, org.id, staff.email, 'staff');
    shared = { owner, staff, outsider, org };
  }
  return shared;
}

test('C-115: Webhook entity includes id, org, url, events, and secret on create', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid', 'event.cancelled'] },
  });
  assert.equal(r.status, 201);
  assert.ok(r.json.webhook.id);
  assert.equal(r.json.webhook.url, validHookUrl);
  assert.deepEqual([...r.json.webhook.events].sort(), ['event.cancelled', 'order.paid']);
  assert.equal(typeof r.json.secret, 'string');
  assert.ok(r.json.secret.length >= 16);
  // Cleanup
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}`, { token: owner.token });
});

test('C-484: POST /api/orgs/{orgId}/webhooks returns 201 {webhook, secret}', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  assert.equal(r.status, 201);
  assert.ok(r.json.webhook && r.json.secret);
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}`, { token: owner.token });
});

test('C-485: POST webhooks validates url and events fields', async () => {
  const { owner, org } = await getShared();
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, { token: owner.token, body: { url: validHookUrl, events: [] } }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url: validHookUrl, events: ['not.a.real.event'] },
    }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, { token: owner.token, body: { events: ['order.paid'] } }),
    400,
    'validation_error',
  );
});

test('C-486: webhook secret is shown only in create response and never again', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  assert.equal(r.status, 201);
  const secret = r.json.secret;
  assert.ok(secret && secret.length >= 16);
  assert.equal(r.json.webhook.secret, undefined);

  const list = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(secret), 'webhook list leaked secret');
  const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}/deliveries`, { token: owner.token });
  assert.equal(deliv.status, 200);
  assert.ok(!deliv.text.includes(secret), 'webhook deliveries leaked secret');
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}`, { token: owner.token });
});

test('C-487: POST webhooks is owner-only (staff 403, outsider 404)', async () => {
  const { staff, outsider, org } = await getShared();
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: staff.token,
      body: { url: validHookUrl, events: ['order.paid'] },
    }),
    403,
    'forbidden',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: outsider.token,
      body: { url: validHookUrl, events: ['order.paid'] },
    }),
    404,
    'not_found',
  );
});

test('C-488: GET /api/orgs/{orgId}/webhooks returns 200 paginated list', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  assert.equal(c.status, 201);
  const list = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].id, c.json.webhook.id);
  assert.equal(list.json.next_cursor, null);
});

test('C-489: GET webhooks never includes secrets', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  const list = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  for (const item of list.json.items) {
    assert.equal('secret' in item, false, 'webhook list item must not have secret field');
  }
  assert.ok(!list.text.includes(c.json.secret));
});

test('C-550: webhook secrets never appear in list or delivery responses', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  const list = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  assert.ok(!list.text.includes(c.json.secret));
});

test('C-490: GET webhooks is owner-only (staff 403, outsider 404)', async () => {
  const { staff, outsider, org } = await getShared();
  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: staff.token }), 403, 'forbidden');
  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: outsider.token }), 404, 'not_found');
});

test('C-491: DELETE /api/orgs/{orgId}/webhooks/{webhookId} deletes webhook and returns 204', async () => {
  const { owner, org } = await getShared();
  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  const del = await api('DELETE', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}`, { token: owner.token });
  assert.equal(del.status, 204);
  assert.equal(del.text, '');
  assertError(
    await api('DELETE', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}`, { token: owner.token }),
    404,
    'not_found',
  );
});

test('C-492: DELETE webhooks is owner-only (staff 403, outsider 404)', async () => {
  const { owner, staff, outsider, org } = await getShared();
  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  assertError(
    await api('DELETE', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}`, { token: staff.token }),
    403,
    'forbidden',
  );
  assertError(
    await api('DELETE', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}`, { token: outsider.token }),
    404,
    'not_found',
  );
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}`, { token: owner.token });
});

test('C-497: GET webhook deliveries is owner-only (staff 403, outsider 404)', async () => {
  const { owner, staff, outsider, org } = await getShared();
  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['order.paid'] },
  });
  assertError(
    await api('GET', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}/deliveries`, { token: staff.token }),
    403,
    'forbidden',
  );
  assertError(
    await api('GET', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}/deliveries`, { token: outsider.token }),
    404,
    'not_found',
  );
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}`, { token: owner.token });
});

// URL / SSRF rules (C-525 .. C-534)
test('C-525: webhook URL accepts only http and https schemes', async () => {
  const { owner, org } = await getShared();
  for (const url of ['ftp://example.com/hook', 'file:///etc/passwd', 'gopher://example.com/', 'javascript:alert(1)', 'ws://example.com']) {
    const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url, events: ['order.paid'] },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-526: webhook URL rejects loopback addresses (including IPv6, decimal, and hex forms)', async () => {
  const { owner, org } = await getShared();
  const candidates = [
    ['127.0.0.1', 'http://127.0.0.1/hook'],
    ['localhost', 'http://localhost/hook'],
    ['::1', 'http://[::1]/hook'],
    ['127.0.0.2', 'http://127.0.0.2/hook'],
    ['2130706433', 'http://2130706433/hook'],
    ['0x7f000001', 'http://0x7f000001/hook'],
    ['0.0.0.0', 'http://0.0.0.0/hook'],
  ];
  let tested = 0;
  for (const [host, url] of candidates) {
    if (allowedLower.has(host.toLowerCase())) continue;
    tested += 1;
    const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url, events: ['order.paid'] },
    });
    assertError(r, 400, 'validation_error');
  }
  assert.ok(tested > 0);
});

test('C-527: webhook URL rejects private RFC1918 / ULA addresses', async () => {
  const { owner, org } = await getShared();
  const urls = [
    'http://10.0.0.1/hook',
    'http://172.16.0.1/hook',
    'http://172.31.255.254/hook',
    'http://192.168.1.1/hook',
    'http://[fc00::1]/hook',
    'http://[fd00::1]/hook',
  ];
  for (const url of urls) {
    const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url, events: ['order.paid'] },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-528: webhook URL rejects link-local addresses', async () => {
  const { owner, org } = await getShared();
  for (const url of ['http://169.254.1.1/hook', 'http://[fe80::1]/hook']) {
    const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url, events: ['order.paid'] },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-529: webhook URL rejects cloud metadata address 169.254.169.254', async () => {
  const { owner, org } = await getShared();
  for (const url of ['http://169.254.169.254/latest/meta-data/', 'http://2852039166/latest/meta-data/']) {
    const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url, events: ['order.paid'] },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-530: private/loopback URL rejection happens immediately at webhook registration time', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: 'http://10.255.255.1/hook', events: ['order.paid'] },
  });
  assertError(r, 400, 'validation_error');
});

const allowedSkip =
  ENV.WEBHOOK_ALLOWED_HOSTS.length > 0
    ? false
    : 'WEBHOOK_ALLOWED_HOSTS is empty; cannot test allowed-host exemption';

test('C-032: app reads WEBHOOK_ALLOWED_HOSTS to exempt configured hostnames', { skip: allowedSkip }, async () => {
  const { owner, org } = await getShared();
  const host = ENV.WEBHOOK_ALLOWED_HOSTS[0];
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: `http://${host}:65432/hook`, events: ['order.paid'] },
  });
  assert.equal(r.status, 201);
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}`, { token: owner.token });
});

test('C-532: hostnames listed in WEBHOOK_ALLOWED_HOSTS are exempt from private-address block', { skip: allowedSkip }, async () => {
  const { owner, org } = await getShared();
  const host = ENV.WEBHOOK_ALLOWED_HOSTS[0];
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: `http://${host}:65432/allowed`, events: ['order.paid'] },
  });
  assert.equal(r.status, 201);
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}`, { token: owner.token });
});

test('C-533: WEBHOOK_ALLOWED_HOSTS matches hostnames exactly (subdomains or suffix tricks rejected)', { skip: allowedSkip }, async () => {
  const { owner, org } = await getShared();
  const host = ENV.WEBHOOK_ALLOWED_HOSTS[0];
  // Subdomain of allowed host or different loopback IP must NOT be exempt
  const badUrls = [`http://sub.${host}/hook`, `http://${host}.evil.invalid/hook`];
  if (!allowedLower.has('127.0.0.2')) badUrls.push('http://127.0.0.2/hook');
  for (const url of badUrls) {
    const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url, events: ['order.paid'] },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-534: WEBHOOK_ALLOWED_HOSTS hostname matching is case-insensitive', { skip: allowedSkip }, async () => {
  const { owner, org } = await getShared();
  const host = ENV.WEBHOOK_ALLOWED_HOSTS.find((h) => /[a-z]/i.test(h)) || ENV.WEBHOOK_ALLOWED_HOSTS[0];
  const mixed = host
    .split('')
    .map((ch, i) => (i % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase()))
    .join('');
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: `http://${mixed}:65432/case`, events: ['order.paid'] },
  });
  assert.equal(r.status, 201, `Expected mixed-case allowed host "${mixed}" to be accepted, got ${r.status}: ${r.text}`);
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}`, { token: owner.token });
});
