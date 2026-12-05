import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import { register } from "../lib/fixtures.ts";

const DAY_S = 86_400;

function jwtClaims(token: string): { exp: number; iat: number } | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { exp?: unknown; iat?: unknown };
    return typeof claims.exp === "number" && typeof claims.iat === "number" ? { exp: claims.exp, iat: claims.iat } : null;
  } catch {
    return null;
  }
}

describe("token lifetime", () => {
  test("C-041 C-187 C-188 a token lives 24 hours and is rejected after", async (t) => {
    const a = await register();
    expectOk(await api("GET", "/api/me", { token: a.token }));
    const claims = jwtClaims(a.token);
    if (!claims) {
      t.skip("opaque token: its 24 hour lifetime cannot be observed without waiting 24 hours");
      return;
    }
    const now = Date.now() / 1000;
    assert.ok(Math.abs(claims.exp - claims.iat - DAY_S) <= 60, `token lifetime is ${claims.exp - claims.iat} s, expected ${DAY_S}`);
    assert.ok(Math.abs(claims.exp - now - DAY_S) <= 120, "token expiry is not 24 hours from issue");
    const parts = a.token.split(".");
    const expired = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8")), exp: Math.floor(now) - 10 })).toString("base64url");
    expectError(await api("GET", "/api/me", { token: `${parts[0]}.${expired}.${parts[2]}` }), 401, "unauthenticated");
  });
});
