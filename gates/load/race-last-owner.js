// Race gate: an org always keeps at least one owner, also when owners demote or remove each other
// at the same moment. Each round makes a fresh org with two or three owners and fires one of:
// mutual demotion, mutual removal, every owner demoting themselves, or a demotion ring of three.
// Invariants: at least one owner is left; the owners left are exactly the initial ones minus the
// targets of the successful requests; at least one request succeeded; every refusal is
// 409 last_owner, 403 forbidden (the caller was demoted first) or 404 not_found (removed first).
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, addMember, rq, batch,
  errorCode, listAll,
} from './lib/api.js';

const ROUNDS = 24;
const REPEAT = 4;

export const options = {
  batch: 12, batchPerHost: 12,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 4, iterations: ROUNDS, maxDuration: '180s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  return { users: [register('owner-a'), register('owner-b'), register('owner-c')] };
}

const demote = (orgId, actor, target) => ({
  target: target.id,
  r: rq('PATCH', `/orgs/${orgId}/members/${target.id}`, { role: 'staff' }, actor.token, { name: 'demote member' }),
});
const remove = (orgId, actor, target) => ({
  target: target.id,
  r: rq('DELETE', `/orgs/${orgId}/members/${target.id}`, null, actor.token, { name: 'remove member' }),
});

export default function (ctx) {
  round('last-owner', () => {
    const [a, b, c] = ctx.users;
    const variant = __ITER % 4;
    const owners = variant === 3 ? [a, b, c] : [a, b];
    const org = createOrg(a);
    for (const o of owners.slice(1)) addMember(a, org.id, o, 'owner');

    // Each request is sent REPEAT times so retries of the same intent also overlap.
    let plan;
    if (variant === 0) plan = [demote(org.id, a, b), demote(org.id, b, a)];
    else if (variant === 1) plan = [remove(org.id, a, b), remove(org.id, b, a)];
    else if (variant === 2) plan = [demote(org.id, a, a), demote(org.id, b, b)];
    else plan = [demote(org.id, a, b), demote(org.id, b, c), demote(org.id, c, a)];
    const sends = [];
    for (let i = 0; i < REPEAT; i++) sends.push(...plan);
    const replies = batch(sends.map((s) => s.r));
    noServerErrors(replies);

    const hit = new Set();
    let wrong = 0;
    replies.forEach((r, i) => {
      if (r.status === 200 || r.status === 204) hit.add(sends[i].target);
      else if (r.status === 409 && errorCode(r) === 'last_owner') return;
      else if (r.status === 403 && errorCode(r) === 'forbidden') return;
      else if (r.status === 404 && errorCode(r) === 'not_found') return;
      else wrong++;
    });

    // Read the member list as whoever is still an owner.
    const left = owners.filter((o) => !hit.has(o.id));
    const reader = left[0] || a;
    const members = listAll(reader.token, `/orgs/${org.id}/members`, 'members').items;
    const ownerIds = members.filter((m) => m.role === 'owner').map((m) => m.user.id).sort();
    const expectedIds = left.map((o) => o.id).sort();

    invariants('last-owner', {
      'at least one owner left': ownerIds.length >= 1,
      'owners left = initial owners minus successful targets': JSON.stringify(ownerIds) === JSON.stringify(expectedIds),
      'at least one request succeeded': hit.size >= 1,
      'every refusal is last_owner, forbidden or not_found': wrong === 0,
    });
  });
}
