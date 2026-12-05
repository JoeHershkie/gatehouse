import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertError,
  assertNoSecretsInUser,
  assertOpaqueId,
  loginUser,
  registerUser,
  uniqueEmail,
} from './lib/client.mjs';

test('C-100: User entity has id, email, and name fields', async () => {
  const u = await registerUser({ name: 'Alice Model' });
  assertOpaqueId(u.user.id, 'user.id');
  assert.equal(u.user.email.toLowerCase(), u.email.toLowerCase());
  assert.equal(u.user.name, 'Alice Model');
});

test('C-101: User email is unique', async () => {
  const email = uniqueEmail('uniq');
  await registerUser({ email });
  const r = await api('POST', '/api/auth/register', {
    body: { email, password: 'ValidPassword123!', name: 'Second' },
  });
  assertError(r, 409, 'email_taken');
});

test('C-102: User email uniqueness is case-insensitive', async () => {
  const email = uniqueEmail('CaseUniq');
  await registerUser({ email: email.toLowerCase() });
  const r = await api('POST', '/api/auth/register', {
    body: { email: email.toUpperCase(), password: 'ValidPassword123!', name: 'Upper' },
  });
  assertError(r, 409, 'email_taken');
});

test('C-149: POST /api/auth/register returns 201 {user, token}', async () => {
  const email = uniqueEmail('reg149');
  const res = await api('POST', '/api/auth/register', {
    body: { email, password: 'ValidPassword123!', name: 'Reg User' },
  });
  assert.equal(res.status, 201);
  assert.ok(res.json.user && typeof res.json.user === 'object');
  assert.equal(typeof res.json.token, 'string');
  assert.ok(res.json.token.length >= 16);
});

test('C-150: POST /api/auth/register validates required body fields email, password, name', async () => {
  const rNoEmail = await api('POST', '/api/auth/register', {
    body: { password: 'ValidPassword123!', name: 'No Email' },
  });
  assertError(rNoEmail, 400, 'validation_error');
  const rNoPass = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('nopw'), name: 'No Pw' },
  });
  assertError(rNoPass, 400, 'validation_error');
  const rNoName = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('noname'), password: 'ValidPassword123!' },
  });
  assertError(rNoName, 400, 'validation_error');
});

test('C-151: POST /api/auth/register requires no authentication', async () => {
  const res = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('noauth'), password: 'ValidPassword123!', name: 'Anon' },
  });
  assert.equal(res.status, 201);
});

test('C-152: POST /api/auth/login returns 200 {user, token}', async () => {
  const u = await registerUser();
  const res = await loginUser(u.email, u.password);
  assert.equal(res.status, 200);
  assert.equal(res.json.user.id, u.user.id);
  assert.equal(typeof res.json.token, 'string');
  assert.ok(res.json.token.length >= 16);
});

test('C-153: POST /api/auth/login requires email and password body fields', async () => {
  const r1 = await api('POST', '/api/auth/login', { body: { email: uniqueEmail('l1') } });
  assertError(r1, 400, 'validation_error');
  const r2 = await api('POST', '/api/auth/login', { body: { password: 'ValidPassword123!' } });
  assertError(r2, 400, 'validation_error');
});

test('C-154: POST /api/auth/login requires no authentication', async () => {
  const u = await registerUser();
  const res = await loginUser(u.email, u.password);
  assert.equal(res.status, 200);
});

test('C-155: POST /api/auth/logout returns 204', async () => {
  const u = await registerUser();
  const res = await api('POST', '/api/auth/logout', { token: u.token });
  assert.equal(res.status, 204);
  assert.equal(res.text, '');
});

test('C-156: POST /api/auth/logout requires authentication', async () => {
  const res = await api('POST', '/api/auth/logout');
  assertError(res, 401, 'unauthenticated');
});

test('C-157: GET /api/me returns 200 {user}', async () => {
  const u = await registerUser({ name: 'Me User' });
  const res = await api('GET', '/api/me', { token: u.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.user.id, u.user.id);
  assert.equal(res.json.user.name, 'Me User');
});

test('C-158: GET /api/me requires authentication', async () => {
  assertError(await api('GET', '/api/me'), 401, 'unauthenticated');
});

test('C-178: password minimum length is 10 characters (9 rejected, 10 accepted)', async () => {
  const r9 = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('pw9'), password: 'a'.repeat(9), name: 'Pw9' },
  });
  assertError(r9, 400, 'validation_error');

  const r10 = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('pw10'), password: 'a'.repeat(10), name: 'Pw10' },
  });
  assert.equal(r10.status, 201);
});

test('C-179: password maximum length is 1,024 characters (1024 accepted, 1025 rejected)', async () => {
  const pw1024 = 'p'.repeat(1024);
  const email1024 = uniqueEmail('pw1024');
  const r1024 = await api('POST', '/api/auth/register', {
    body: { email: email1024, password: pw1024, name: 'Pw1024' },
  });
  assert.equal(r1024.status, 201);
  // Also verify login works with full 1024-char password (catches silent bcrypt 72-byte truncation if wrong suffix passes!)
  const okLogin = await loginUser(email1024, pw1024);
  assert.equal(okLogin.status, 200);

  const r1025 = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('pw1025'), password: 'p'.repeat(1025), name: 'Pw1025' },
  });
  assertError(r1025, 400, 'validation_error');
});

test('C-181: duplicate email on register returns 409 email_taken', async () => {
  const u = await registerUser();
  const r = await api('POST', '/api/auth/register', {
    body: { email: u.email, password: 'AnotherPassword123!', name: 'Dup' },
  });
  assertError(r, 409, 'email_taken');
});

test('C-182: register duplicate check is case-insensitive', async () => {
  const base = uniqueEmail('MixedCase');
  await registerUser({ email: base });
  const flipped = base.replace(/[a-z]/g, (c, idx) => (idx % 2 === 0 ? c.toUpperCase() : c));
  const r = await api('POST', '/api/auth/register', {
    body: { email: flipped, password: 'AnotherPassword123!', name: 'Dup' },
  });
  assertError(r, 409, 'email_taken');
});

test('C-183: login email comparison is case-insensitive', async () => {
  const u = await registerUser({ email: uniqueEmail('LoginCase').toLowerCase() });
  const r = await loginUser(u.email.toUpperCase(), u.password);
  assert.equal(r.status, 200);
  assert.equal(r.json.user.id, u.user.id);
});

test('C-184: login does not reveal whether an email exists', async () => {
  const u = await registerUser();
  const badPw = await loginUser(u.email, 'DefinitelyWrongPass999');
  const unknownEmail = await loginUser(uniqueEmail('nonexistent'), 'DefinitelyWrongPass999');
  assertError(badPw, 401, 'unauthenticated');
  assertError(unknownEmail, 401, 'unauthenticated');
  assert.equal(badPw.json.error.message, unknownEmail.json.error.message);
});

test('C-185: login failure returns 401 unauthenticated', async () => {
  const u = await registerUser();
  const res = await loginUser(u.email, 'WrongPassword999!');
  assertError(res, 401, 'unauthenticated');
});

test('C-186: login failure returns identical message for unknown email and wrong password', async () => {
  const u = await registerUser();
  const r1 = await loginUser(u.email, 'WrongPassword123!');
  const r2 = await loginUser(uniqueEmail('unknown186'), 'WrongPassword123!');
  assertError(r1, 401, 'unauthenticated');
  assertError(r2, 401, 'unauthenticated');
  assert.deepEqual(r1.json, r2.json);
});

test('C-189: token is rejected with 401 after logout', async () => {
  const u = await registerUser();
  const before = await api('GET', '/api/me', { token: u.token });
  assert.equal(before.status, 200);
  const out = await api('POST', '/api/auth/logout', { token: u.token });
  assert.equal(out.status, 204);
  const after = await api('GET', '/api/me', { token: u.token });
  assertError(after, 401, 'unauthenticated');
  // Second logout with already-revoked token must also be 401
  const out2 = await api('POST', '/api/auth/logout', { token: u.token });
  assertError(out2, 401, 'unauthenticated');
});

test('C-190: exceeding login failure threshold returns 429 rate_limited', async () => {
  const u = await registerUser();
  for (let i = 0; i < 10; i++) {
    const r = await loginUser(u.email, `WrongPass_${i}_12345`);
    assertError(r, 401, 'unauthenticated');
  }
  const r11 = await loginUser(u.email, 'WrongPass_11_12345');
  assertError(r11, 429, 'rate_limited');
});

test('C-191: exactly 10 failures return 401 and the 11th returns 429 rate_limited', async () => {
  const u = await registerUser();
  for (let i = 1; i <= 10; i++) {
    const r = await loginUser(u.email, `WrongPassword_${i}`);
    assertError(r, 401, 'unauthenticated');
  }
  // 11th attempt (even with different case email!) must return 429
  const r11 = await loginUser(u.email.toUpperCase(), u.password);
  assertError(r11, 429, 'rate_limited');
});

test('C-193: login rate limit is scoped to that email and does not block other emails', async () => {
  const u1 = await registerUser();
  const u2 = await registerUser();
  for (let i = 0; i < 10; i++) {
    await loginUser(u1.email, 'WrongPassword123!');
  }
  const blocked = await loginUser(u1.email, u1.password);
  assertError(blocked, 429, 'rate_limited');
  const unaffected = await loginUser(u2.email, u2.password);
  assert.equal(unaffected.status, 200);
});

test('C-194: rate-limited email returns 429 even with the correct password', async () => {
  const u = await registerUser();
  for (let i = 0; i < 10; i++) {
    const r = await loginUser(u.email, 'WrongPassword123!');
    assertError(r, 401, 'unauthenticated');
  }
  const rightPw = await loginUser(u.email, u.password);
  assertError(rightPw, 429, 'rate_limited');
});

test('C-208: user objects never include password hashes', async () => {
  const u = await registerUser();
  assertNoSecretsInUser(u.user, [u.password]);
  const me = await api('GET', '/api/me', { token: u.token });
  assert.equal(me.status, 200);
  assertNoSecretsInUser(me.json.user, [u.password]);
  const lg = await loginUser(u.email, u.password);
  assert.equal(lg.status, 200);
  assertNoSecretsInUser(lg.json.user, [u.password]);
});

test('C-209: user objects never include tokens', async () => {
  const u = await registerUser();
  assertNoSecretsInUser(u.user, [u.token]);
  const me = await api('GET', '/api/me', { token: u.token });
  assert.equal(me.status, 200);
  assertNoSecretsInUser(me.json.user, [u.token]);
});

test('C-548: passwords never appear in API responses', async () => {
  const pw = 'SuperSecretPass!98765';
  const u = await registerUser({ password: pw });
  assert.ok(!u.res.text.includes(pw), 'register response leaked password');
  const lg = await loginUser(u.email, pw);
  assert.ok(!lg.text.includes(pw), 'login response leaked password');
  const me = await api('GET', '/api/me', { token: u.token });
  assert.ok(!me.text.includes(pw), '/api/me leaked password');
});

test('C-549: auth tokens never appear in responses where they do not belong', async () => {
  const u = await registerUser();
  const me = await api('GET', '/api/me', { token: u.token });
  assert.equal(me.status, 200);
  assert.ok(!me.text.includes(u.token), '/api/me leaked auth token');
  const orgs = await api('GET', '/api/orgs', { token: u.token });
  assert.equal(orgs.status, 200);
  assert.ok(!orgs.text.includes(u.token), '/api/orgs leaked auth token');
});
