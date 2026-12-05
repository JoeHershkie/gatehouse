import test from 'node:test';
import assert from 'node:assert/strict';
import { assertError, loginUser, registerUser, sleep } from './lib/client.mjs';

let sharedWindowRun = null;
function runWindowExperiment() {
  if (!sharedWindowRun) {
    sharedWindowRun = (async () => {
      const u = await registerUser();
      const t0 = Date.now();
      for (let i = 0; i < 10; i++) {
        const r = await loginUser(u.email, `WrongPass_${i}_12345`);
        assertError(r, 401, 'unauthenticated');
      }
      const blockedImmediate = await loginUser(u.email, u.password);
      assertError(blockedImmediate, 429, 'rate_limited');

      await sleep(2000);
      const stillBlockedAt2s = await loginUser(u.email, u.password);
      assertError(stillBlockedAt2s, 429, 'rate_limited');

      const waitMs = Math.max(0, t0 + 62_000 - Date.now());
      await sleep(waitMs);

      const afterWindow = await loginUser(u.email, u.password);
      return { blockedImmediate, stillBlockedAt2s, afterWindow };
    })();
  }
  return sharedWindowRun;
}

test('C-192: login rate limit persists during the 60-second window', async () => {
  const { blockedImmediate, stillBlockedAt2s } = await runWindowExperiment();
  assertError(blockedImmediate, 429, 'rate_limited');
  assertError(stillBlockedAt2s, 429, 'rate_limited');
});

test('C-195: login rate limit is lifted once the 60-second window passes', async () => {
  const { afterWindow } = await runWindowExperiment();
  assert.equal(
    afterWindow.status,
    200,
    `Expected login to succeed after 60s window passed, got ${afterWindow.status}: ${afterWindow.text}`,
  );
  assert.equal(typeof afterWindow.json.token, 'string');
});
