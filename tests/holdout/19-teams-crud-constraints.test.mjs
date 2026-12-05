import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  addTeamMember,
  api,
  assertError,
  assertIsoUtcZ,
  assertJsonContentType,
  assertNoSecretsInUser,
  assertOpaqueId,
  createEvent,
  createOrg,
  createTeam,
  createTicketType,
  deleteTeam,
  patchTeam,
  publishEvent,
  registerUser,
  removeTeamMember,
} from './lib/client.mjs';

async function paginateAll(path, token, limit) {
  const all = [];
  let cursor = null;
  let pages = 0;
  const seen = new Set();
  while (true) {
    pages += 1;
    assert.ok(pages <= 100, `pagination loop exceeded 100 pages on ${path}`);
    const sep = path.includes('?') ? '&' : '?';
    const qs = [];
    if (limit !== undefined) qs.push(`limit=${limit}`);
    if (cursor) qs.push(`cursor=${encodeURIComponent(cursor)}`);
    const fullPath = qs.length ? `${path}${sep}${qs.join('&')}` : path;
    const res = await api('GET', fullPath, { token });
    assert.equal(res.status, 200, `GET ${fullPath} failed (${res.status}): ${res.text}`);
    assert.ok(Array.isArray(res.json.items));
    assert.ok('next_cursor' in res.json);
    all.push(...res.json.items);
    if (res.json.next_cursor === null) break;
    assert.equal(typeof res.json.next_cursor, 'string');
    assert.ok(!seen.has(res.json.next_cursor), 'duplicate cursor detected');
    seen.add(res.json.next_cursor);
    cursor = res.json.next_cursor;
  }
  return all;
}

// --- Team CRUD endpoints (C-572 .. C-586) ---

test('C-572: POST /api/orgs/{orgId}/teams returns 201 {team}', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const res = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token,
    body: { name: 'Toronto' },
  });
  assert.equal(res.status, 201);
  assertJsonContentType(res, 'create team');
  assert.ok(res.json.team && typeof res.json.team === 'object');
  const t = res.json.team;
  assertOpaqueId(t.id, 'team.id');
  assert.equal(t.name, 'Toronto');
  assert.equal(t.parent_team_id, null);
  if (t.org_id !== undefined) assert.equal(t.org_id, org.id);
  if (t.created_at !== undefined) assertIsoUtcZ(t.created_at, 'team.created_at');

  // Unauthenticated -> 401
  assertError(await api('POST', `/api/orgs/${org.id}/teams`, { body: { name: 'NoAuth' } }), 401, 'unauthenticated');
});

test('C-573: POST /api/orgs/{orgId}/teams validates name and optional parent_team_id', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);

  // Explicit null parent_team_id -> root
  const rRoot = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token,
    body: { name: 'Root', parent_team_id: null },
  });
  assert.equal(rRoot.status, 201);
  assert.equal(rRoot.json.team.parent_team_id, null);

  // Duplicate name allowed (not unique)
  const rDup = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token,
    body: { name: 'Root' },
  });
  assert.equal(rDup.status, 201);
  assert.notEqual(rDup.json.team.id, rRoot.json.team.id);

  // Child with parent_team_id
  const rChild = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token,
    body: { name: 'Music', parent_team_id: rRoot.json.team.id },
  });
  assert.equal(rChild.status, 201);
  assert.equal(rChild.json.team.parent_team_id, rRoot.json.team.id);

  // Validation errors -> 400 validation_error
  for (const badBody of [
    {},
    { name: '' },
    { name: 123 },
    { name: 'a'.repeat(201) },
    { name: 'Valid', parent_team_id: 12345 },
  ]) {
    const r = await api('POST', `/api/orgs/${org.id}/teams`, { token: owner.token, body: badBody });
    assertError(r, 400, 'validation_error');
  }

  // Unknown parent_team_id -> 404
  const rUnk = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token,
    body: { name: 'Orphan', parent_team_id: '00000000-0000-4000-8000-000000000404' },
  });
  assertError(rUnk, 404, 'not_found');
});

test('C-574: GET /api/orgs/{orgId}/teams returns 200 paginated list oldest first', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const createdIds = [];
  for (let i = 0; i < 5; i++) {
    const { team } = await createTeam(owner.token, org.id, { name: `T${i}` });
    createdIds.push(team.id);
  }

  const p1 = await api('GET', `/api/orgs/${org.id}/teams?limit=2`, { token: owner.token });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.items.length, 2);
  assert.equal(typeof p1.json.next_cursor, 'string');

  const all = await paginateAll(`/api/orgs/${org.id}/teams`, owner.token, 2);
  assert.deepEqual(all.map((t) => t.id), createdIds);

  // Exact boundary -> next_cursor null
  const exact = await api('GET', `/api/orgs/${org.id}/teams?limit=5`, { token: owner.token });
  assert.equal(exact.status, 200);
  assert.equal(exact.json.items.length, 5);
  assert.equal(exact.json.next_cursor, null);

  // Invalid limit / forged cursor -> 400
  assertError(await api('GET', `/api/orgs/${org.id}/teams?limit=0`, { token: owner.token }), 400, 'validation_error');
  assertError(await api('GET', `/api/orgs/${org.id}/teams?cursor=forged`, { token: owner.token }), 400, 'validation_error');
});

test('C-575: GET /api/orgs/{orgId}/teams items carry id, name, and parent_team_id', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: root } = await createTeam(owner.token, org.id, { name: 'Canada' });
  const { team: child } = await createTeam(owner.token, org.id, { name: 'Toronto', parent_team_id: root.id });

  const r = await api('GET', `/api/orgs/${org.id}/teams`, { token: owner.token });
  assert.equal(r.status, 200);
  const byId = new Map(r.json.items.map((t) => [t.id, t]));
  assert.equal(byId.get(root.id).name, 'Canada');
  assert.equal(byId.get(root.id).parent_team_id, null);
  assert.equal(byId.get(child.id).name, 'Toronto');
  assert.equal(byId.get(child.id).parent_team_id, root.id);
});

test('C-576: GET /api/orgs/{orgId}/teams allowed for any org member; non-member gets 404', async () => {
  const owner = await registerUser();
  const staffNone = await registerUser();
  const staffInTeam = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staffNone.email, 'staff');
  await addMember(owner.token, org.id, staffInTeam.email, 'staff');

  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'Branch A' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'Branch B' });
  await addTeamMember(owner.token, org.id, t1.id, staffInTeam.user.id, 'member');

  // Staff in no team sees all teams
  const rNone = await api('GET', `/api/orgs/${org.id}/teams`, { token: staffNone.token });
  assert.equal(rNone.status, 200);
  assert.equal(rNone.json.items.length, 2);

  // Staff in Branch A still sees Branch B in team list (rule 4 limits events, not teams)
  const rScoped = await api('GET', `/api/orgs/${org.id}/teams`, { token: staffInTeam.token });
  assert.equal(rScoped.status, 200);
  const ids = new Set(rScoped.json.items.map((t) => t.id));
  assert.ok(ids.has(t1.id) && ids.has(t2.id));

  // Non-member -> 404 (even with invalid query param: 404 before 400)
  assertError(await api('GET', `/api/orgs/${org.id}/teams?limit=0`, { token: outsider.token }), 404, 'not_found');
});

test('C-577: PATCH /api/orgs/{orgId}/teams/{teamId} returns 200 {team}', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'Old Name' });

  const { res, team: updated } = await patchTeam(owner.token, org.id, team.id, { name: 'New Name' });
  assert.equal(res.status, 200);
  assertJsonContentType(res, 'patch team');
  assert.equal(updated.id, team.id);
  assert.equal(updated.name, 'New Name');
  assert.equal(updated.parent_team_id, null);
});

test('C-578: PATCH /api/orgs/{orgId}/teams/{teamId} updates name, parent_team_id, either or both', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: a } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: b } = await createTeam(owner.token, org.id, { name: 'B' });
  const { team: c } = await createTeam(owner.token, org.id, { name: 'C', parent_team_id: a.id });

  // Name only preserves parent_team_id
  const p1 = await patchTeam(owner.token, org.id, c.id, { name: 'C-renamed' });
  assert.equal(p1.res.status, 200);
  assert.equal(p1.team.name, 'C-renamed');
  assert.equal(p1.team.parent_team_id, a.id);

  // parent_team_id only preserves name
  const p2 = await patchTeam(owner.token, org.id, c.id, { parent_team_id: b.id });
  assert.equal(p2.res.status, 200);
  assert.equal(p2.team.name, 'C-renamed');
  assert.equal(p2.team.parent_team_id, b.id);

  // Both together (promoting back to root via null)
  const p3 = await patchTeam(owner.token, org.id, c.id, { name: 'C-root', parent_team_id: null });
  assert.equal(p3.res.status, 200);
  assert.equal(p3.team.name, 'C-root');
  assert.equal(p3.team.parent_team_id, null);
});

test('C-579: PATCH /api/orgs/{orgId}/teams/{teamId} is org-owner only; staff and leads get 403', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const lead = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: child } = await createTeam(owner.token, org.id, { name: 'Child', parent_team_id: root.id });
  await addTeamMember(owner.token, org.id, root.id, lead.user.id, 'lead');

  // Staff in no team -> 403 (even with invalid body: 403 before 400)
  assertError((await patchTeam(staff.token, org.id, child.id, { name: '' })).res, 403, 'forbidden');
  // Lead of root (ancestor of child) -> still 403 on both root and child
  assertError((await patchTeam(lead.token, org.id, root.id, { name: 'Hacked' })).res, 403, 'forbidden');
  assertError((await patchTeam(lead.token, org.id, child.id, { name: 'Hacked' })).res, 403, 'forbidden');
  // Non-member -> 404
  assertError((await patchTeam(outsider.token, org.id, child.id, { name: 'Hacked' })).res, 404, 'not_found');
  // Non-existent team for staff -> 404 before 403
  assertError((await patchTeam(lead.token, org.id, '00000000-0000-4000-8000-000000000404', { name: 'X' })).res, 404, 'not_found');
});

test('C-580: DELETE /api/orgs/{orgId}/teams/{teamId} returns 204 and removes team', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'Temp' });

  const del = await deleteTeam(owner.token, org.id, team.id);
  assert.equal(del.status, 204);
  assert.equal(del.text, '');

  // Gone from list and subsequent DELETE/GET members -> 404
  const list = await api('GET', `/api/orgs/${org.id}/teams`, { token: owner.token });
  assert.equal(list.json.items.some((t) => t.id === team.id), false);
  assertError(await deleteTeam(owner.token, org.id, team.id), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/teams/${team.id}/members`, { token: owner.token }), 404, 'not_found');
});

test('C-581: DELETE /api/orgs/{orgId}/teams/{teamId} is org-owner only; staff and leads get 403', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const lead = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: child } = await createTeam(owner.token, org.id, { name: 'Child', parent_team_id: root.id });
  await addTeamMember(owner.token, org.id, root.id, lead.user.id, 'lead');

  assertError(await deleteTeam(staff.token, org.id, child.id), 403, 'forbidden');
  assertError(await deleteTeam(lead.token, org.id, child.id), 403, 'forbidden');
  assertError(await deleteTeam(lead.token, org.id, root.id), 403, 'forbidden');
  assertError(await deleteTeam(outsider.token, org.id, child.id), 404, 'not_found');
});

test('C-582: GET /api/orgs/{orgId}/teams/{teamId}/members returns 200 paginated list of {user, role}', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'Ops' });

  const users = [];
  for (let i = 0; i < 4; i++) {
    const u = await registerUser();
    await addMember(owner.token, org.id, u.email, 'staff');
    const role = i === 0 ? 'lead' : 'member';
    await addTeamMember(owner.token, org.id, team.id, u.user.id, role);
    users.push({ u, role });
  }

  const all = await paginateAll(`/api/orgs/${org.id}/teams/${team.id}/members`, owner.token, 2);
  assert.equal(all.length, 4);
  for (let i = 0; i < 4; i++) {
    assert.equal(all[i].user.id, users[i].u.user.id);
    assert.equal(all[i].role, users[i].role);
    assertNoSecretsInUser(all[i].user, [users[i].u.password, users[i].u.token]);
  }
});

test('C-583: GET /api/orgs/{orgId}/teams/{teamId}/members callable by any org member; non-member 404', async () => {
  const owner = await registerUser();
  const staffA = await registerUser();
  const staffNone = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staffA.email, 'staff');
  await addMember(owner.token, org.id, staffNone.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, staffA.user.id, 'member');

  // Staff in A can inspect members of B
  assert.equal((await api('GET', `/api/orgs/${org.id}/teams/${tB.id}/members`, { token: staffA.token })).status, 200);
  // Staff in no team can inspect members of A
  assert.equal((await api('GET', `/api/orgs/${org.id}/teams/${tA.id}/members`, { token: staffNone.token })).status, 200);
  // Non-member -> 404
  assertError(await api('GET', `/api/orgs/${org.id}/teams/${tA.id}/members`, { token: outsider.token }), 404, 'not_found');
  // Unknown team -> 404
  assertError(
    await api('GET', `/api/orgs/${org.id}/teams/00000000-0000-4000-8000-000000000404/members`, { token: owner.token }),
    404,
    'not_found',
  );
});

test('C-584: POST /api/orgs/{orgId}/teams/{teamId}/members returns 201 {team_id, user, role}', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'Stage' });

  const r = await api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
    token: owner.token,
    body: { user_id: staff.user.id, role: 'lead' },
  });
  assert.equal(r.status, 201);
  assertJsonContentType(r, 'add team member');
  assert.equal(r.json.team_id, team.id);
  assert.equal(r.json.user.id, staff.user.id);
  assert.equal(r.json.role, 'lead');
  assertNoSecretsInUser(r.json.user, [staff.password, staff.token]);
});

test('C-585: POST /api/orgs/{orgId}/teams/{teamId}/members rejects invalid role or missing user_id with 400 validation_error', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'Audio' });

  for (const body of [
    { user_id: staff.user.id, role: 'owner' },
    { user_id: staff.user.id, role: 'staff' },
    { user_id: staff.user.id, role: '' },
    { user_id: staff.user.id },
    { role: 'member' },
    { user_id: 12345, role: 'member' },
  ]) {
    const r = await api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
      token: owner.token,
      body,
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-586: DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId} returns 204', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'Lights' });
  await addTeamMember(owner.token, org.id, team.id, staff.user.id, 'member');

  const del = await removeTeamMember(owner.token, org.id, team.id, staff.user.id);
  assert.equal(del.status, 204);
  assert.equal(del.text, '');

  const list = await api('GET', `/api/orgs/${org.id}/teams/${team.id}/members`, { token: owner.token });
  assert.equal(list.json.items.length, 0);
});

// --- Membership prerequisite (C-596) ---

test('C-596: adding a user who is not an org member to a team returns 404 not_found', async () => {
  const owner = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'Core' });

  // Existing user not in org
  const r1 = await api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
    token: owner.token,
    body: { user_id: outsider.user.id, role: 'member' },
  });
  assertError(r1, 404, 'not_found');

  // Non-existent user_id
  const r2 = await api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
    token: owner.token,
    body: { user_id: '00000000-0000-4000-8000-000000000404', role: 'member' },
  });
  assertError(r2, 404, 'not_found');
});

// --- Managing teams rules (C-621 .. C-637) ---

test('C-621: only org owners can create root teams; staff and leads get 403', async () => {
  const owner = await registerUser();
  const staffNone = await registerUser();
  const lead = await registerUser();
  const member = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staffNone.email, 'staff');
  await addMember(owner.token, org.id, lead.email, 'staff');
  await addMember(owner.token, org.id, member.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  await addTeamMember(owner.token, org.id, root.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, root.id, member.user.id, 'member');

  for (const caller of [staffNone, lead, member]) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/teams`, { token: caller.token, body: { name: 'RogueRoot' } }),
      403,
      'forbidden',
    );
    assertError(
      await api('POST', `/api/orgs/${org.id}/teams`, {
        token: caller.token,
        body: { name: 'RogueRootNull', parent_team_id: null },
      }),
      403,
      'forbidden',
    );
  }
});

test('C-622: lead of a team or any of its ancestors can create child teams under it', async () => {
  const owner = await registerUser();
  const rootLead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, rootLead.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Canada' });
  await addTeamMember(owner.token, org.id, root.id, rootLead.user.id, 'lead');

  // Direct child under team they lead
  const r1 = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: rootLead.token,
    body: { name: 'Ontario', parent_team_id: root.id },
  });
  assert.equal(r1.status, 201);
  const ontario = r1.json.team;
  assert.equal(ontario.parent_team_id, root.id);

  // Grandchild under descendant team (rootLead is ancestor lead)
  const r2 = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: rootLead.token,
    body: { name: 'Toronto', parent_team_id: ontario.id },
  });
  assert.equal(r2.status, 201);
  assert.equal(r2.json.team.parent_team_id, ontario.id);
});

test('C-623: team member, staff in no team, or lead of another branch cannot create child team (403)', async () => {
  const owner = await registerUser();
  const staffNone = await registerUser();
  const rootMember = await registerUser();
  const otherLead = await registerUser();
  const childLead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staffNone.email, 'staff');
  await addMember(owner.token, org.id, rootMember.email, 'staff');
  await addMember(owner.token, org.id, otherLead.email, 'staff');
  await addMember(owner.token, org.id, childLead.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tA1 } = await createTeam(owner.token, org.id, { name: 'A1', parent_team_id: tA.id });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });

  await addTeamMember(owner.token, org.id, tA.id, rootMember.user.id, 'member');
  await addTeamMember(owner.token, org.id, tB.id, otherLead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, tA1.id, childLead.user.id, 'lead');

  // None of these may create a child under tA (even childLead cannot create upward under parent tA!)
  for (const caller of [staffNone, rootMember, otherLead, childLead]) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/teams`, {
        token: caller.token,
        body: { name: 'UnauthorizedChild', parent_team_id: tA.id },
      }),
      403,
      'forbidden',
    );
  }
});

test('C-624: org owner can add and remove team members anywhere including first and last team', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: leaf } = await createTeam(owner.token, org.id, { name: 'Leaf', parent_team_id: root.id });

  // Owner adds staff to their first team
  const add1 = await addTeamMember(owner.token, org.id, leaf.id, staff.user.id, 'member');
  assert.equal(add1.role, 'member');
  // Owner adds to root as lead
  const add2 = await addTeamMember(owner.token, org.id, root.id, staff.user.id, 'lead');
  assert.equal(add2.role, 'lead');
  // Owner removes from both including last team
  assert.equal((await removeTeamMember(owner.token, org.id, leaf.id, staff.user.id)).status, 204);
  assert.equal((await removeTeamMember(owner.token, org.id, root.id, staff.user.id)).status, 204);
});

test('C-625: lead can add and remove members and leads in any team in their subtree', async () => {
  const owner = await registerUser();
  const rootLead = await registerUser();
  const alice = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, rootLead.email, 'staff');
  await addMember(owner.token, org.id, alice.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: mid } = await createTeam(owner.token, org.id, { name: 'Mid', parent_team_id: root.id });
  const { team: leaf } = await createTeam(owner.token, org.id, { name: 'Leaf', parent_team_id: mid.id });

  await addTeamMember(owner.token, org.id, root.id, rootLead.user.id, 'lead');
  // Owner puts alice into root (her first team, inside rootLead's subtree)
  await addTeamMember(owner.token, org.id, root.id, alice.user.id, 'member');

  // rootLead adds alice as lead in mid, and member in leaf
  const addMid = await api('POST', `/api/orgs/${org.id}/teams/${mid.id}/members`, {
    token: rootLead.token,
    body: { user_id: alice.user.id, role: 'lead' },
  });
  assert.equal(addMid.status, 201);
  assert.equal(addMid.json.role, 'lead');

  const addLeaf = await api('POST', `/api/orgs/${org.id}/teams/${leaf.id}/members`, {
    token: rootLead.token,
    body: { user_id: alice.user.id, role: 'member' },
  });
  assert.equal(addLeaf.status, 201);
  assert.equal(addLeaf.json.role, 'member');

  // rootLead can remove alice from leaf and mid (she still remains in root)
  assert.equal((await removeTeamMember(rootLead.token, org.id, leaf.id, alice.user.id)).status, 204);
  assert.equal((await removeTeamMember(rootLead.token, org.id, mid.id, alice.user.id)).status, 204);
});

test('C-626: lead adding an org member from outside their subtree returns 403 forbidden', async () => {
  const owner = await registerUser();
  const leadA = await registerUser();
  const memberB = await registerUser();
  const memberParent = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, leadA.email, 'staff');
  await addMember(owner.token, org.id, memberB.email, 'staff');
  await addMember(owner.token, org.id, memberParent.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A', parent_team_id: root.id });
  const { team: tA1 } = await createTeam(owner.token, org.id, { name: 'A1', parent_team_id: tA.id });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B', parent_team_id: root.id });

  await addTeamMember(owner.token, org.id, tA.id, leadA.user.id, 'lead');
  await addTeamMember(owner.token, org.id, tB.id, memberB.user.id, 'member');
  await addTeamMember(owner.token, org.id, root.id, memberParent.user.id, 'member');

  // memberB is in sibling team B (not in tA's subtree) -> 403
  assertError(
    await api('POST', `/api/orgs/${org.id}/teams/${tA1.id}/members`, {
      token: leadA.token,
      body: { user_id: memberB.user.id, role: 'member' },
    }),
    403,
    'forbidden',
  );

  // memberParent is in parent team Root (above tA, not in tA's subtree) -> 403
  assertError(
    await api('POST', `/api/orgs/${org.id}/teams/${tA1.id}/members`, {
      token: leadA.token,
      body: { user_id: memberParent.user.id, role: 'member' },
    }),
    403,
    'forbidden',
  );
});

test('C-627: lead adding a user in no team (their first team) returns 403 forbidden', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const ungrouped = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  await addMember(owner.token, org.id, ungrouped.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  await addTeamMember(owner.token, org.id, tA.id, lead.user.id, 'lead');

  assertError(
    await api('POST', `/api/orgs/${org.id}/teams/${tA.id}/members`, {
      token: lead.token,
      body: { user_id: ungrouped.user.id, role: 'member' },
    }),
    403,
    'forbidden',
  );
});

test('C-628: lead removing a user from their last team returns 403 forbidden', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const alice = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  await addMember(owner.token, org.id, alice.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: child } = await createTeam(owner.token, org.id, { name: 'Child', parent_team_id: root.id });
  await addTeamMember(owner.token, org.id, root.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, root.id, alice.user.id, 'member');
  await addTeamMember(owner.token, org.id, child.id, alice.user.id, 'member');

  // Alice is in 2 teams: removing from child succeeds
  assert.equal((await removeTeamMember(lead.token, org.id, child.id, alice.user.id)).status, 204);
  // Now root is Alice's last team in the org: lead gets 403
  assertError(await removeTeamMember(lead.token, org.id, root.id, alice.user.id), 403, 'forbidden');
});

test('C-629: lead removing themselves from their last team returns 403 forbidden', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: child } = await createTeam(owner.token, org.id, { name: 'Child', parent_team_id: root.id });
  await addTeamMember(owner.token, org.id, root.id, lead.user.id, 'lead');

  // Only in root -> self-removal returns 403
  assertError(await removeTeamMember(lead.token, org.id, root.id, lead.user.id), 403, 'forbidden');

  // Add lead to child too -> now lead can remove themselves from child, then root becomes last team -> 403
  await addTeamMember(owner.token, org.id, child.id, lead.user.id, 'member');
  assert.equal((await removeTeamMember(lead.token, org.id, child.id, lead.user.id)).status, 204);
  assertError(await removeTeamMember(lead.token, org.id, root.id, lead.user.id), 403, 'forbidden');
});

test('C-630: same user can belong to several teams with different roles', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'Music' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'Sports' });

  const r1 = await addTeamMember(owner.token, org.id, t1.id, staff.user.id, 'lead');
  const r2 = await addTeamMember(owner.token, org.id, t2.id, staff.user.id, 'member');
  assert.equal(r1.role, 'lead');
  assert.equal(r2.role, 'member');

  const m1 = await api('GET', `/api/orgs/${org.id}/teams/${t1.id}/members`, { token: owner.token });
  const m2 = await api('GET', `/api/orgs/${org.id}/teams/${t2.id}/members`, { token: owner.token });
  assert.equal(m1.json.items.find((m) => m.user.id === staff.user.id).role, 'lead');
  assert.equal(m2.json.items.find((m) => m.user.id === staff.user.id).role, 'member');
});

test('C-631: adding someone already in that team returns 409 already_member regardless of role', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'Music' });

  await addTeamMember(owner.token, org.id, team.id, staff.user.id, 'member');

  // Same role -> 409 already_member
  assertError(
    await api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
      token: owner.token,
      body: { user_id: staff.user.id, role: 'member' },
    }),
    409,
    'already_member',
  );
  // Different role -> 409 already_member
  assertError(
    await api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
      token: owner.token,
      body: { user_id: staff.user.id, role: 'lead' },
    }),
    409,
    'already_member',
  );
});

test('C-632: removing someone who is not in the team returns 404 not_found', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const otherStaff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  await addMember(owner.token, org.id, otherStaff.email, 'staff');

  const { team } = await createTeam(owner.token, org.id, { name: 'Music' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');

  // Owner removing org member not in team -> 404
  assertError(await removeTeamMember(owner.token, org.id, team.id, otherStaff.user.id), 404, 'not_found');
  // Lead removing org member not in team -> 404 (not 403 last-team)
  assertError(await removeTeamMember(lead.token, org.id, team.id, otherStaff.user.id), 404, 'not_found');
  // Unknown user id -> 404
  assertError(
    await removeTeamMember(owner.token, org.id, team.id, '00000000-0000-4000-8000-000000000404'),
    404,
    'not_found',
  );
});

test('C-633: removing a user from the org removes them from all its teams', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'T1' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'T2' });
  await addTeamMember(owner.token, org.id, t1.id, staff.user.id, 'lead');
  await addTeamMember(owner.token, org.id, t2.id, staff.user.id, 'member');

  const delOrgMember = await api('DELETE', `/api/orgs/${org.id}/members/${staff.user.id}`, { token: owner.token });
  assert.equal(delOrgMember.status, 204);

  const m1 = await api('GET', `/api/orgs/${org.id}/teams/${t1.id}/members`, { token: owner.token });
  const m2 = await api('GET', `/api/orgs/${org.id}/teams/${t2.id}/members`, { token: owner.token });
  assert.equal(m1.json.items.some((m) => m.user.id === staff.user.id), false);
  assert.equal(m2.json.items.some((m) => m.user.id === staff.user.id), false);

  // Re-adding to org does not restore team memberships
  await addMember(owner.token, org.id, staff.email, 'staff');
  const m1After = await api('GET', `/api/orgs/${org.id}/teams/${t1.id}/members`, { token: owner.token });
  assert.equal(m1After.json.items.some((m) => m.user.id === staff.user.id), false);
});

test('C-634: deleting a team removes its memberships', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'Disposable' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'Other' });
  await addTeamMember(owner.token, org.id, t1.id, staff.user.id, 'member');
  const { event: ev2 } = await createEvent(owner.token, org.id, { title: 'Other Ev', team_id: t2.id });

  // While staff is in t1, ev2 is 404
  assertError(await api('GET', `/api/orgs/${org.id}/events/${ev2.id}`, { token: staff.token }), 404, 'not_found');

  // Deleting t1 (no events, no child teams) succeeds even though it has members, and removes those memberships
  assert.equal((await deleteTeam(owner.token, org.id, t1.id)).status, 204);

  // Staff now belongs to no team -> rule 3 applies -> sees ev2!
  const seen = await api('GET', `/api/orgs/${org.id}/events/${ev2.id}`, { token: staff.token });
  assert.equal(seen.status, 200);
  assert.equal(seen.json.event.id, ev2.id);
});

test('C-635: when owner removes staff from their last team, rule 3 applies and they see every event again', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, staff.user.id, 'member');
  const { event: evB } = await createEvent(owner.token, org.id, { title: 'B Event', team_id: tB.id });

  // Scoped to A -> cannot see B
  assertError(await api('GET', `/api/orgs/${org.id}/events/${evB.id}`, { token: staff.token }), 404, 'not_found');

  // Owner removes staff from tA (last team)
  assert.equal((await removeTeamMember(owner.token, org.id, tA.id, staff.user.id)).status, 204);

  // Now staff is in no team -> sees evB
  const r = await api('GET', `/api/orgs/${org.id}/events/${evB.id}`, { token: staff.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.id, evB.id);
});

test('C-636: staff without right to manage a team get 403 on PATCH, DELETE, add and remove members', async () => {
  const owner = await registerUser();
  const memberA = await registerUser();
  const leadB = await registerUser();
  const target = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, memberA.email, 'staff');
  await addMember(owner.token, org.id, leadB.email, 'staff');
  await addMember(owner.token, org.id, target.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, memberA.user.id, 'member');
  await addTeamMember(owner.token, org.id, tB.id, leadB.user.id, 'lead');
  await addTeamMember(owner.token, org.id, tA.id, target.user.id, 'member');
  await addTeamMember(owner.token, org.id, tB.id, target.user.id, 'member');

  for (const caller of [memberA, leadB]) {
    assertError((await patchTeam(caller.token, org.id, tA.id, { name: 'No' })).res, 403, 'forbidden');
    assertError(await deleteTeam(caller.token, org.id, tA.id), 403, 'forbidden');
    assertError(
      await api('POST', `/api/orgs/${org.id}/teams/${tA.id}/members`, {
        token: caller.token,
        body: { user_id: leadB.user.id, role: 'member' },
      }),
      403,
      'forbidden',
    );
    assertError(await removeTeamMember(caller.token, org.id, tA.id, target.user.id), 403, 'forbidden');
  }
});

test('C-637: teams of other orgs return 404 on team routes, parent_team_id, and event team_id', async () => {
  const owner1 = await registerUser();
  const owner2 = await registerUser();
  const { org: org1 } = await createOrg(owner1.token);
  const { org: org2 } = await createOrg(owner2.token);
  // Make owner1 also an owner of org2 to prove cross-org isolation is org-scoped, not just user-scoped
  await addMember(owner2.token, org2.id, owner1.email, 'owner');

  const { team: t1 } = await createTeam(owner1.token, org1.id, { name: 'Org1Team' });
  const { team: t2 } = await createTeam(owner2.token, org2.id, { name: 'Org2Team' });
  const { event: ev1 } = await createEvent(owner1.token, org1.id, { title: 'Ev1' });

  // Accessing org2's team under org1 path -> 404
  assertError((await patchTeam(owner1.token, org1.id, t2.id, { name: 'X' })).res, 404, 'not_found');
  assertError(await deleteTeam(owner1.token, org1.id, t2.id), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org1.id}/teams/${t2.id}/members`, { token: owner1.token }), 404, 'not_found');
  assertError(
    await api('POST', `/api/orgs/${org1.id}/teams/${t2.id}/members`, {
      token: owner1.token,
      body: { user_id: owner1.user.id, role: 'member' },
    }),
    404,
    'not_found',
  );
  assertError(await removeTeamMember(owner1.token, org1.id, t2.id, owner1.user.id), 404, 'not_found');

  // parent_team_id from org2 when creating/patching team in org1 -> 404
  assertError(
    await api('POST', `/api/orgs/${org1.id}/teams`, {
      token: owner1.token,
      body: { name: 'CrossParent', parent_team_id: t2.id },
    }),
    404,
    'not_found',
  );
  assertError((await patchTeam(owner1.token, org1.id, t1.id, { parent_team_id: t2.id })).res, 404, 'not_found');

  // event team_id from org2 when creating/patching event in org1 -> 404
  assertError(
    await api('POST', `/api/orgs/${org1.id}/events`, {
      token: owner1.token,
      body: {
        title: 'CrossEv',
        description: 'd',
        timezone: 'UTC',
        starts_at_local: '2028-06-15T10:00',
        ends_at_local: '2028-06-15T12:00',
        team_id: t2.id,
      },
    }),
    404,
    'not_found',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org1.id}/events/${ev1.id}`, {
      token: owner1.token,
      body: { team_id: t2.id },
    }),
    404,
    'not_found',
  );
});

// --- Constraints & new error codes (C-658 .. C-667) ---

test('C-658: creating teams up to level 5 returns 201; level 6 returns 400 team_too_deep', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);

  const { team: l1 } = await createTeam(owner.token, org.id, { name: 'L1' });
  const { team: l2 } = await createTeam(owner.token, org.id, { name: 'L2', parent_team_id: l1.id });
  const { team: l3 } = await createTeam(owner.token, org.id, { name: 'L3', parent_team_id: l2.id });
  const { team: l4 } = await createTeam(owner.token, org.id, { name: 'L4', parent_team_id: l3.id });
  const { team: l5 } = await createTeam(owner.token, org.id, { name: 'L5', parent_team_id: l4.id });
  assert.equal(l5.parent_team_id, l4.id);

  const r6 = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token,
    body: { name: 'L6', parent_team_id: l5.id },
  });
  assertError(r6, 400, 'team_too_deep');
});

test('C-659: moving a team whose descendants would exceed level 5 returns 400 team_too_deep', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);

  // Chain A: A1 -> A2 -> A3 (depth 3)
  const { team: a1 } = await createTeam(owner.token, org.id, { name: 'A1' });
  const { team: a2 } = await createTeam(owner.token, org.id, { name: 'A2', parent_team_id: a1.id });
  const { team: a3 } = await createTeam(owner.token, org.id, { name: 'A3', parent_team_id: a2.id });

  // Subtree B: B1 -> B2 -> B3 (height 3)
  const { team: b1 } = await createTeam(owner.token, org.id, { name: 'B1' });
  const { team: b2 } = await createTeam(owner.token, org.id, { name: 'B2', parent_team_id: b1.id });
  await createTeam(owner.token, org.id, { name: 'B3', parent_team_id: b2.id });

  // Moving B1 under A3 -> B1=4, B2=5, B3=6 -> 400 team_too_deep
  const failMove = await patchTeam(owner.token, org.id, b1.id, { parent_team_id: a3.id });
  assertError(failMove.res, 400, 'team_too_deep');

  // Moving B1 under A2 -> B1=3, B2=4, B3=5 -> 200 OK!
  const okMove = await patchTeam(owner.token, org.id, b1.id, { parent_team_id: a2.id });
  assert.equal(okMove.res.status, 200);
  assert.equal(okMove.team.parent_team_id, a2.id);
});

test('C-660: setting a team parent_team_id to itself returns 400 team_cycle', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'Self' });

  const r = await patchTeam(owner.token, org.id, team.id, { parent_team_id: team.id });
  assertError(r.res, 400, 'team_cycle');
});

test('C-661: setting a team parent_team_id to any descendant returns 400 team_cycle', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);

  const { team: l1 } = await createTeam(owner.token, org.id, { name: 'L1' });
  const { team: l2 } = await createTeam(owner.token, org.id, { name: 'L2', parent_team_id: l1.id });
  const { team: l3 } = await createTeam(owner.token, org.id, { name: 'L3', parent_team_id: l2.id });
  const { team: l4 } = await createTeam(owner.token, org.id, { name: 'L4', parent_team_id: l3.id });
  const { team: l5 } = await createTeam(owner.token, org.id, { name: 'L5', parent_team_id: l4.id });

  // Direct child
  assertError((await patchTeam(owner.token, org.id, l1.id, { parent_team_id: l2.id })).res, 400, 'team_cycle');
  // Grandchild
  assertError((await patchTeam(owner.token, org.id, l1.id, { parent_team_id: l3.id })).res, 400, 'team_cycle');
  // Deepest descendant (where depth would also exceed 5 -> team_cycle wins per B8)
  assertError((await patchTeam(owner.token, org.id, l1.id, { parent_team_id: l5.id })).res, 400, 'team_cycle');
});

test('C-662: deleting a team with child teams returns 409 team_not_empty', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: parent } = await createTeam(owner.token, org.id, { name: 'Parent' });
  const { team: child } = await createTeam(owner.token, org.id, { name: 'Child', parent_team_id: parent.id });

  assertError(await deleteTeam(owner.token, org.id, parent.id), 409, 'team_not_empty');

  // After deleting child, parent can be deleted
  assert.equal((await deleteTeam(owner.token, org.id, child.id)).status, 204);
  assert.equal((await deleteTeam(owner.token, org.id, parent.id)).status, 204);
});

test('C-663: deleting a team with events (draft, published, or cancelled) returns 409 team_not_empty', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);

  // Draft event blocks delete; moving draft event off allows delete
  const { team: tDraft } = await createTeam(owner.token, org.id, { name: 'TDraft' });
  const { event: draftEv } = await createEvent(owner.token, org.id, { title: 'Draft', team_id: tDraft.id });
  assertError(await deleteTeam(owner.token, org.id, tDraft.id), 409, 'team_not_empty');
  const moveOff = await api('PATCH', `/api/orgs/${org.id}/events/${draftEv.id}`, {
    token: owner.token,
    body: { team_id: null },
  });
  assert.equal(moveOff.status, 200);
  assert.equal((await deleteTeam(owner.token, org.id, tDraft.id)).status, 204);

  // Published event blocks delete
  const { team: tPub } = await createTeam(owner.token, org.id, { name: 'TPub' });
  const { event: pubEv } = await createEvent(owner.token, org.id, { title: 'Pub', team_id: tPub.id });
  await createTicketType(owner.token, org.id, pubEv.id, { quantity: 10 });
  await publishEvent(owner.token, org.id, pubEv.id);
  assertError(await deleteTeam(owner.token, org.id, tPub.id), 409, 'team_not_empty');

  // Cancelled event still blocks delete (reading B7: any event status counts)
  const cancelRes = await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/cancel`, { token: owner.token });
  assert.equal(cancelRes.status, 200);
  assertError(await deleteTeam(owner.token, org.id, tPub.id), 409, 'team_not_empty');
});

test('C-664: error code team_too_deep uses HTTP 400 and standard error envelope', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  let parentId = null;
  for (let i = 1; i <= 5; i++) {
    const { team } = await createTeam(owner.token, org.id, { name: `D${i}`, parent_team_id: parentId });
    parentId = team.id;
  }
  const r = await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token,
    body: { name: 'D6', parent_team_id: parentId },
  });
  assertError(r, 400, 'team_too_deep');
});

test('C-665: error code team_cycle uses HTTP 400 and standard error envelope', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: a } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: b } = await createTeam(owner.token, org.id, { name: 'B', parent_team_id: a.id });
  const r = await patchTeam(owner.token, org.id, a.id, { parent_team_id: b.id });
  assertError(r.res, 400, 'team_cycle');
});

test('C-666: error code team_not_empty uses HTTP 409 and standard error envelope', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: a } = await createTeam(owner.token, org.id, { name: 'A' });
  await createTeam(owner.token, org.id, { name: 'B', parent_team_id: a.id });
  assertError(await deleteTeam(owner.token, org.id, a.id), 409, 'team_not_empty');
});

test('C-667: error code already_member on team membership uses HTTP 409 and standard error envelope', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, staff.user.id, 'member');

  const r = await api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
    token: owner.token,
    body: { user_id: staff.user.id, role: 'lead' },
  });
  assertError(r, 409, 'already_member');
});

// --- Concurrency checks for teams ---

test('C-661: concurrent opposing team moves never create a cycle', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: a } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: b } = await createTeam(owner.token, org.id, { name: 'B' });

  const [r1, r2] = await Promise.all([
    patchTeam(owner.token, org.id, a.id, { parent_team_id: b.id }),
    patchTeam(owner.token, org.id, b.id, { parent_team_id: a.id }),
  ]);

  const statuses = [r1.res.status, r2.res.status].sort((x, y) => x - y);
  assert.deepEqual(statuses, [200, 400], `Expected one 200 and one 400 team_cycle, got ${statuses}`);
  const loser = r1.res.status === 400 ? r1.res : r2.res;
  assertError(loser, 400, 'team_cycle');

  // Verify the resulting tree is acyclic
  const list = await api('GET', `/api/orgs/${org.id}/teams`, { token: owner.token });
  const map = new Map(list.json.items.map((t) => [t.id, t.parent_team_id]));
  assert.ok(!(map.get(a.id) === b.id && map.get(b.id) === a.id), 'tree ended in a cycle');
});

test('C-631: concurrent duplicate team member adds produce exactly one 201 and rest 409 already_member', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'RaceTeam' });

  const results = await Promise.all(
    Array.from({ length: 15 }, (_, i) =>
      api('POST', `/api/orgs/${org.id}/teams/${team.id}/members`, {
        token: owner.token,
        body: { user_id: staff.user.id, role: i % 2 === 0 ? 'member' : 'lead' },
      }),
    ),
  );
  const ok = results.filter((r) => r.status === 201);
  const conflicts = results.filter((r) => r.status === 409);
  assert.equal(ok.length, 1, `Expected 1 success, got ${ok.length}`);
  assert.equal(conflicts.length, 14, `Expected 14 conflicts, got ${conflicts.length}`);
  for (const c of conflicts) {
    assertError(c, 409, 'already_member');
  }
});

test('C-663: concurrent team delete racing event creation never leaves an event pointing to a deleted team', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'RaceDel' });

  const [delRes, evRes] = await Promise.all([
    deleteTeam(owner.token, org.id, team.id),
    api('POST', `/api/orgs/${org.id}/events`, {
      token: owner.token,
      body: {
        title: 'Race Event',
        description: 'd',
        timezone: 'UTC',
        starts_at_local: '2028-06-15T10:00',
        ends_at_local: '2028-06-15T12:00',
        team_id: team.id,
      },
    }),
  ]);

  if (delRes.status === 204) {
    assertError(evRes, 404, 'not_found');
  } else {
    assertError(delRes, 409, 'team_not_empty');
    assert.equal(evRes.status, 201);
  }
});
