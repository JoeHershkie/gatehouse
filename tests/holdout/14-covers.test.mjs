import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  createEvent,
  createOrg,
  makeFormFile,
  makeMinimalJpeg,
  makeMinimalPng,
  registerUser,
  setupPublishedEvent,
} from './lib/client.mjs';

test('C-436: PUT cover returns 200 {cover_url}', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const fd = makeFormFile('file', 'cover.png', makeMinimalPng(), 'image/png');
  const r = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, { token: owner.token, formData: fd });
  assert.equal(r.status, 200);
  assert.equal(typeof r.json.cover_url, 'string');
  assert.ok(r.json.cover_url.length > 0);
});

test('C-437: PUT cover requires multipart/form-data file field', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    body: { file: 'not-multipart' },
  });
  assertError(r, 400);
});

test('C-438: PUT cover allows owner and staff, rejects non-member with 404', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  const fd1 = makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png');
  assert.equal((await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, { token: staff.token, formData: fd1 })).status, 200);
  const fd2 = makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png');
  assertError(
    await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, { token: outsider.token, formData: fd2 }),
    404,
    'not_found',
  );
});

test('C-439: GET /api/events/{eventId}/cover returns 200 with uploaded image bytes', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const png = makeMinimalPng();
  const up = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.png', png, 'image/png'),
  });
  assert.equal(up.status, 200);
  const got = await api('GET', up.json.cover_url);
  assert.equal(got.status, 200);
  assert.deepEqual(got.buffer, png);
});

test('C-440: GET /api/events/{eventId}/cover requires no authentication', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png'),
  });
  const got = await api('GET', `/api/events/${event.id}/cover`);
  assert.equal(got.status, 200);
});

test('C-441: GET /api/events/{eventId}/cover serves published events only (404 for draft and cancelled)', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { event: draft } = await createEvent(owner.token, org.id);
  const up = await api('PUT', `/api/orgs/${org.id}/events/${draft.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png'),
  });
  assert.equal(up.status, 200);
  assertError(await api('GET', `/api/events/${draft.id}/cover`), 404, 'not_found');

  const { owner: o2, org: org2, event: pub } = await setupPublishedEvent();
  await api('PUT', `/api/orgs/${org2.id}/events/${pub.id}/cover`, {
    token: o2.token,
    formData: makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png'),
  });
  assert.equal((await api('GET', `/api/events/${pub.id}/cover`)).status, 200);
  await api('POST', `/api/orgs/${org2.id}/events/${pub.id}/cancel`, { token: o2.token });
  assertError(await api('GET', `/api/events/${pub.id}/cover`), 404, 'not_found');
});

test('C-474: PNG files are accepted for covers', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'img.png', makeMinimalPng(), 'image/png'),
  });
  assert.equal(r.status, 200);
});

test('C-475: JPEG files are accepted for covers', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'img.jpg', makeMinimalJpeg(), 'image/jpeg'),
  });
  assert.equal(r.status, 200);
});

test('C-476: cover detection ignores filename (PNG named .txt accepted, text named .png rejected)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const ok = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'actually-a-png.txt', makeMinimalPng(), 'text/plain'),
  });
  assert.equal(ok.status, 200);

  const bad = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'sneaky.png', Buffer.from('hello plain text'), 'text/plain'),
  });
  assertError(bad, 400, 'unsupported_media_type');
});

test('C-477: cover detection ignores Content-Type header (JPEG with text/plain accepted, text with image/png rejected)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const ok = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'pic.bin', makeMinimalJpeg(), 'application/octet-stream'),
  });
  assert.equal(ok.status, 200);

  const bad = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'fake.png', Buffer.from('GIF89a\x01\x00\x01\x00'), 'image/png'),
  });
  assertError(bad, 400, 'unsupported_media_type');
});

test('C-478: non-PNG/JPEG cover upload (GIF, SVG, plain text) returns 400 unsupported_media_type', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const [name, content, ct] of [
    ['a.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'image/svg+xml'],
    ['a.gif', 'GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'image/gif'],
    ['a.txt', 'just text', 'image/jpeg'],
  ]) {
    const r = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
      token: owner.token,
      formData: makeFormFile('file', name, Buffer.from(content), ct),
    });
    assertError(r, 400, 'unsupported_media_type');
  }
});

test('C-479: cover image over 5,242,880 bytes returns 413 payload_too_large', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const png = makeMinimalPng();
  const oversized = Buffer.concat([png, Buffer.alloc(5_242_881 - png.length, 0x00)]);
  assert.equal(oversized.length, 5_242_881);
  const r = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'huge.png', oversized, 'image/png'),
  });
  assertError(r, 413, 'payload_too_large');
});

test('C-480: cover is served with correct Content-Type (image/png or image/jpeg)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'a.txt', makeMinimalPng(), 'text/plain'),
  });
  const rPng = await api('GET', `/api/events/${event.id}/cover`);
  assert.equal(rPng.status, 200);
  assert.match(rPng.headers.get('content-type') || '', /image\/png/i);

  await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'b.txt', makeMinimalJpeg(), 'text/plain'),
  });
  const rJpg = await api('GET', `/api/events/${event.id}/cover`);
  assert.equal(rJpg.status, 200);
  assert.match(rJpg.headers.get('content-type') || '', /image\/jpeg/i);
});

test('C-481: uploading a new cover replaces the old one', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const png = makeMinimalPng();
  const jpg = makeMinimalJpeg();
  await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'first.png', png, 'image/png'),
  });
  assert.deepEqual((await api('GET', `/api/events/${event.id}/cover`)).buffer, png);

  await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'second.jpg', jpg, 'image/jpeg'),
  });
  const after = await api('GET', `/api/events/${event.id}/cover`);
  assert.equal(after.status, 200);
  assert.deepEqual(after.buffer, jpg);
});

test('C-482: event objects include cover_url field after upload', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const up = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png'),
  });
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.event.cover_url, up.json.cover_url);
});

test('C-483: event cover_url is null when no cover has been uploaded', async () => {
  const { event } = await setupPublishedEvent();
  assert.ok('cover_url' in event);
  assert.equal(event.cover_url, null);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.event.cover_url, null);
});
