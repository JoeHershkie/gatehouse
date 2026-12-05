import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  assertNoSecretsInUser,
  assertOpaqueId,
  createOrg,
  extractOrgFromListItem,
  registerUser,
  uniqueEmail,
  uniqueSlug,
} from './lib/client.mjs';

test('C-096: any authenticated user can create an organization', async () => {
  const u = await registerUser();
  const { res, org } = await createOrg(u.token);
  assert.equal(res.status, 201);
  assertOpaqueId(org.id, 'org.id');
});

test('C-097: within an org, a user has exactly one role', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  // Adding same user again with a different role must fail with 409 already_member
  const dup = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: staff.email, role: 'owner' },
  });
  assertError(dup, 409, 'already_member');
  // Promoting via PATCH replaces role so user still appears once
  const pat = await api('PATCH', `/api/orgs/${org.id}/members/${staff.user.id}`, {
    token: owner.token,
    body: { role: 'owner' },
  });
  assert.equal(pat.status, 200);
  assert.equal(pat.json.role, 'owner');
  const list = await api('GET', `/api/orgs/${org.id}/members`, { token: owner.token });
  assert.equal(list.status, 200);
  const matches = list.json.items.filter((m) => m.user.id === staff.user.id);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].role, 'owner');
});

test('C-098: membership role values are only owner or staff', async () => {
  const owner = await registerUser();
  const u = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const badRole of ['admin', 'member', 'attendee', 'OWNER', '']) {
    const r = await api('POST', `/api/orgs/${org.id}/members`, {
      token: owner.token,
      body: { email: u.email, role: badRole },
    });
    assertError(r, 400, 'validation_error');
  }
  const ok = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: u.email, role: 'staff' },
  });
  assert.equal(ok.status, 201);
  const badPatch = await api('PATCH', `/api/orgs/${org.id}/members/${u.user.id}`, {
    token: owner.token,
    body: { role: 'admin' },
  });
  assertError(badPatch, 400, 'validation_error');
});

test('C-099: non-member is treated as plain attendee (404 on org routes)', async () => {
  const owner = await registerUser();
  const attendee = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('GET', `/api/orgs/${org.id}`, { token: attendee.token });
  assertError(r, 404, 'not_found');
});

test('C-103: Organization entity includes id, name, and slug', async () => {
  const owner = await registerUser();
  const slug = uniqueSlug('ent');
  const { org } = await createOrg(owner.token, { name: 'Entity Org', slug });
  assertOpaqueId(org.id, 'org.id');
  assert.equal(org.name, 'Entity Org');
  assert.equal(org.slug, slug);
});

test('C-104: Organization slug is globally unique across users', async () => {
  const u1 = await registerUser();
  const u2 = await registerUser();
  const slug = uniqueSlug('glob');
  await createOrg(u1.token, { slug });
  const r = await api('POST', '/api/orgs', {
    token: u2.token,
    body: { name: 'Other Org', slug },
  });
  assertError(r, 409, 'slug_taken');
});

test('C-105: Membership links org, user, and role (owner or staff)', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  const m = await addMember(owner.token, org.id, staff.email, 'staff');
  assert.equal(m.user.id, staff.user.id);
  assert.equal(m.role, 'staff');
  assertNoSecretsInUser(m.user, [staff.password, staff.token]);
});

test('C-159: POST /api/orgs returns 201 {org}', async () => {
  const u = await registerUser();
  const slug = uniqueSlug('o159');
  const r = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Org 159', slug } });
  assert.equal(r.status, 201);
  assert.ok(r.json.org);
  assert.equal(r.json.org.slug, slug);
});

test('C-160: POST /api/orgs requires name and slug fields', async () => {
  const u = await registerUser();
  assertError(await api('POST', '/api/orgs', { token: u.token, body: { name: 'No Slug' } }), 400, 'validation_error');
  assertError(await api('POST', '/api/orgs', { token: u.token, body: { slug: uniqueSlug('noname') } }), 400, 'validation_error');
  assertError(await api('POST', '/api/orgs', { token: u.token, body: { name: '', slug: uniqueSlug('empty') } }), 400, 'validation_error');
});

test('C-161: POST /api/orgs makes creator an owner of the new org', async () => {
  const u = await registerUser();
  const { org } = await createOrg(u.token);
  const members = await api('GET', `/api/orgs/${org.id}/members`, { token: u.token });
  assert.equal(members.status, 200);
  assert.equal(members.json.items.length, 1);
  assert.equal(members.json.items[0].user.id, u.user.id);
  assert.equal(members.json.items[0].role, 'owner');
});

test('C-162: POST /api/orgs requires authentication', async () => {
  const r = await api('POST', '/api/orgs', { body: { name: 'Anon', slug: uniqueSlug('anon') } });
  assertError(r, 401, 'unauthenticated');
});

test('C-163: GET /api/orgs returns 200 paginated list of orgs', async () => {
  const u = await registerUser();
  const { org: o1 } = await createOrg(u.token);
  const { org: o2 } = await createOrg(u.token);
  const r = await api('GET', '/api/orgs', { token: u.token });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.items));
  assert.equal(r.json.next_cursor, null);
  const ids = r.json.items.map((x) => extractOrgFromListItem(x).org.id);
  assert.deepEqual(ids, [o1.id, o2.id]);
});

test('C-164: GET /api/orgs returns only orgs the caller belongs to', async () => {
  const u1 = await registerUser();
  const u2 = await registerUser();
  const { org: o1 } = await createOrg(u1.token);
  const { org: o2 } = await createOrg(u2.token);
  const r = await api('GET', '/api/orgs', { token: u1.token });
  assert.equal(r.status, 200);
  const ids = r.json.items.map((x) => extractOrgFromListItem(x).org.id);
  assert.ok(ids.includes(o1.id));
  assert.ok(!ids.includes(o2.id));
});

test('C-165: GET /api/orgs includes the caller role on each item', async () => {
  const u1 = await registerUser();
  const u2 = await registerUser();
  const { org: ownedOrg } = await createOrg(u1.token);
  const { org: staffOrg } = await createOrg(u2.token);
  await addMember(u2.token, staffOrg.id, u1.email, 'staff');
  const r = await api('GET', '/api/orgs', { token: u1.token });
  assert.equal(r.status, 200);
  const map = new Map(r.json.items.map((item) => {
    const { org, role } = extractOrgFromListItem(item);
    return [org.id, role];
  }));
  assert.equal(map.get(ownedOrg.id), 'owner');
  assert.equal(map.get(staffOrg.id), 'staff');
});

test('C-166: GET /api/orgs requires authentication', async () => {
  assertError(await api('GET', '/api/orgs'), 401, 'unauthenticated');
});

test('C-167: GET /api/orgs/{orgId} returns 200 {org} for member', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const r1 = await api('GET', `/api/orgs/${org.id}`, { token: owner.token });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.org.id, org.id);
  const r2 = await api('GET', `/api/orgs/${org.id}`, { token: staff.token });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.org.id, org.id);
});

test('C-168: GET /api/orgs/{orgId} rejects non-members with 404 and unauth with 401', async () => {
  const owner = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  assertError(await api('GET', `/api/orgs/${org.id}`), 401, 'unauthenticated');
  assertError(await api('GET', `/api/orgs/${org.id}`, { token: outsider.token }), 404, 'not_found');
});

test('C-169: GET /api/orgs/{orgId}/members returns 200 paginated list of {user, role}', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const r = await api('GET', `/api/orgs/${org.id}/members`, { token: staff.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 2);
  assert.equal(r.json.items[0].user.id, owner.user.id);
  assert.equal(r.json.items[0].role, 'owner');
  assert.equal(r.json.items[1].user.id, staff.user.id);
  assert.equal(r.json.items[1].role, 'staff');
  assertNoSecretsInUser(r.json.items[0].user, [owner.password, owner.token]);
});

test('C-170: GET /api/orgs/{orgId}/members requires membership', async () => {
  const owner = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  assertError(await api('GET', `/api/orgs/${org.id}/members`), 401, 'unauthenticated');
  assertError(await api('GET', `/api/orgs/${org.id}/members`, { token: outsider.token }), 404, 'not_found');
});

test('C-171: POST /api/orgs/{orgId}/members returns 201 {user, role}', async () => {
  const owner = await registerUser();
  const u = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: u.email, role: 'staff' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.user.id, u.user.id);
  assert.equal(r.json.role, 'staff');
});

test('C-172: POST /api/orgs/{orgId}/members validates email and role fields', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { role: 'staff' } }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { email: owner.email } }),
    400,
    'validation_error',
  );
});

test('C-173: POST /api/orgs/{orgId}/members is owner-only', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const other = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, {
      token: staff.token,
      body: { email: other.email, role: 'staff' },
    }),
    403,
    'forbidden',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, {
      token: other.token,
      body: { email: other.email, role: 'owner' },
    }),
    404,
    'not_found',
  );
});

test('C-174: PATCH /api/orgs/{orgId}/members/{userId} updates role and returns 200 {user, role}', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const r = await api('PATCH', `/api/orgs/${org.id}/members/${staff.user.id}`, {
    token: owner.token,
    body: { role: 'owner' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.id, staff.user.id);
  assert.equal(r.json.role, 'owner');
});

test('C-175: PATCH /api/orgs/{orgId}/members/{userId} is owner-only', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/members/${staff.user.id}`, {
      token: staff.token,
      body: { role: 'owner' },
    }),
    403,
    'forbidden',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/members/${staff.user.id}`, {
      token: outsider.token,
      body: { role: 'owner' },
    }),
    404,
    'not_found',
  );
});

test('C-176: DELETE /api/orgs/{orgId}/members/{userId} removes member and returns 204', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const r = await api('DELETE', `/api/orgs/${org.id}/members/${staff.user.id}`, { token: owner.token });
  assert.equal(r.status, 204);
  assert.equal(r.text, '');
  // Removed member no longer sees org
  assertError(await api('GET', `/api/orgs/${org.id}`, { token: staff.token }), 404, 'not_found');
});

test('C-177: DELETE /api/orgs/{orgId}/members/{userId} is owner-only', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  assertError(
    await api('DELETE', `/api/orgs/${org.id}/members/${staff.user.id}`, { token: staff.token }),
    403,
    'forbidden',
  );
  assertError(
    await api('DELETE', `/api/orgs/${org.id}/members/${staff.user.id}`, { token: outsider.token }),
    404,
    'not_found',
  );
});

test('C-196: org slug allows only lowercase letters, digits, and hyphens', async () => {
  const u = await registerUser();
  for (const bad of ['UpperCase', 'has_underscore', 'has space', 'bad!slug', 'a.b.c']) {
    const r = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Bad', slug: bad } });
    assertError(r, 400, 'validation_error');
  }
  const good = uniqueSlug('a1-b2');
  const ok = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Good', slug: good } });
  assert.equal(ok.status, 201);
});

test('C-197: org slug length must be 3 to 40 characters', async () => {
  const u = await registerUser();
  assertError(await api('POST', '/api/orgs', { token: u.token, body: { name: 'Short', slug: 'ab' } }), 400, 'validation_error');
  assertError(
    await api('POST', '/api/orgs', { token: u.token, body: { name: 'Long', slug: 'a'.repeat(41) } }),
    400,
    'validation_error',
  );
  // Boundary: 3 chars and 40 chars succeed
  const s3 = uniqueSlug('x').replace(/-/g, '').slice(0, 3);
  const r3 = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Len3', slug: s3 } });
  assert.ok(r3.status === 201 || r3.status === 409, `3-char slug should be valid, got ${r3.status}: ${r3.text}`);
  const s40 = `${uniqueSlug('len40')}-${'a'.repeat(40)}`.slice(0, 40);
  const r40 = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Len40', slug: s40 } });
  assert.equal(r40.status, 201);
});

test('C-198: org slugs are unique', async () => {
  const u = await registerUser();
  const slug = uniqueSlug('u198');
  await createOrg(u.token, { slug });
  const r = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Again', slug } });
  assertError(r, 409, 'slug_taken');
});

test('C-199: duplicate org slug returns 409 slug_taken', async () => {
  const u = await registerUser();
  const { org } = await createOrg(u.token);
  const r = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Dup', slug: org.slug } });
  assertError(r, 409, 'slug_taken');
});

test('C-200: adding a member with an unknown email returns 404 not_found', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: uniqueEmail('nobody'), role: 'staff' },
  });
  assertError(r, 404, 'not_found');
});

test('C-201: adding an existing member returns 409 already_member regardless of role', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const r1 = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: staff.email, role: 'staff' },
  });
  assertError(r1, 409, 'already_member');
  const r2 = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: staff.email.toUpperCase(), role: 'owner' },
  });
  assertError(r2, 409, 'already_member');
});

test('C-202: PATCH member for non-member user returns 404 not_found', async () => {
  const owner = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('PATCH', `/api/orgs/${org.id}/members/${outsider.user.id}`, {
    token: owner.token,
    body: { role: 'staff' },
  });
  assertError(r, 404, 'not_found');
});

test('C-203: DELETE member for non-member user returns 404 not_found', async () => {
  const owner = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('DELETE', `/api/orgs/${org.id}/members/${outsider.user.id}`, { token: owner.token });
  assertError(r, 404, 'not_found');
});

test('C-204: org always retains at least one owner (owner can leave if another owner exists)', async () => {
  const o1 = await registerUser();
  const o2 = await registerUser();
  const { org } = await createOrg(o1.token);
  await addMember(o1.token, org.id, o2.email, 'owner');
  // o1 can remove themselves while o2 remains owner
  const del = await api('DELETE', `/api/orgs/${org.id}/members/${o1.user.id}`, { token: o1.token });
  assert.equal(del.status, 204);
  // Now o2 is last owner and cannot remove themselves
  const delLast = await api('DELETE', `/api/orgs/${org.id}/members/${o2.user.id}`, { token: o2.token });
  assertError(delLast, 409, 'last_owner');
});

test('C-205: removing the last owner returns 409 last_owner', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('DELETE', `/api/orgs/${org.id}/members/${owner.user.id}`, { token: owner.token });
  assertError(r, 409, 'last_owner');
});

test('C-206: demoting the last owner to staff returns 409 last_owner', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('PATCH', `/api/orgs/${org.id}/members/${owner.user.id}`, {
    token: owner.token,
    body: { role: 'staff' },
  });
  assertError(r, 409, 'last_owner');
});
