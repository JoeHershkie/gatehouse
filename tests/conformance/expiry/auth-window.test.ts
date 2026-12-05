import { describe, test } from "node:test";
import { api, expectError, expectStatus, sleep } from "../lib/http.ts";
import { register } from "../lib/fixtures.ts";

const WINDOW_MS = 61_000;

function loginReq(e: string, password: string) {
  return api("POST", "/api/auth/login", { body: { email: e, password } });
}

async function failTimes(e: string, n: number, tag: string): Promise<void> {
  for (let i = 1; i <= n; i++) expectError(await loginReq(e, `wrong-${tag}-${i}`), 401, "unauthenticated");
}

describe("login rate limit window", { concurrency: true }, () => {
  test("C-195 C-192 the limit lifts once the 60 second window passes", async () => {
    const a = await register();
    await failTimes(a.email, 10, "a");
    expectError(await loginReq(a.email, a.password), 429, "rate_limited");
    await sleep(WINDOW_MS);
    expectStatus(await loginReq(a.email, a.password), 200);
  });

  test("C-192 failures more than 60 seconds apart do not add up", async () => {
    const a = await register();
    await failTimes(a.email, 6, "b");
    await sleep(WINDOW_MS);
    await failTimes(a.email, 6, "c");
    expectStatus(await loginReq(a.email, a.password), 200);
  });

  test("C-192 C-191 failures inside 60 seconds add up across the window", async () => {
    const a = await register();
    await failTimes(a.email, 5, "d");
    await sleep(30_000);
    await failTimes(a.email, 5, "e");
    expectError(await loginReq(a.email, a.password), 429, "rate_limited");
  });
});
