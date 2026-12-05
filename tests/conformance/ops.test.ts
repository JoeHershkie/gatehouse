import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { api, expectOk } from "./lib/http.ts";
import { order, world } from "./lib/fixtures.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const read = (name: string): string => readFileSync(resolve(ROOT, name), "utf8");
const COMPOSE_NAMES = ["docker-compose.yml", "docker-compose.yaml", "compose.yaml", "compose.yml"];
const composeName = (): string => COMPOSE_NAMES.find((n) => existsSync(resolve(ROOT, n))) ?? "docker-compose.yml";
const compose = (): string => read(composeName());

function services(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^services:\s*$/.test(l));
  if (start < 0) return out;
  let name = "";
  let body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l)) break;
    const m = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(l);
    if (m?.[1]) {
      if (name) out.set(name, body.join("\n"));
      name = m[1];
      body = [];
    } else body.push(l);
  }
  if (name) out.set(name, body.join("\n"));
  return out;
}

function topVolumes(text: string): string[] {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^volumes:\s*$/.test(l));
  if (start < 0) return [];
  const names: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l)) break;
    const m = /^ {2}([A-Za-z0-9_.-]+):/.exec(l);
    if (m?.[1]) names.push(m[1]);
  }
  return names;
}

describe("submission files", () => {
  test("C-001 C-010 DECISIONS.md lists the judgment calls", () => {
    assert.ok(existsSync(resolve(ROOT, "DECISIONS.md")), "DECISIONS.md is missing");
    const text = read("DECISIONS.md");
    const entries = text.split("\n").filter((l) => /^\s*([-*]|\d+\.)\s+\S/.test(l) || /^#{2,}\s+\S/.test(l));
    assert.ok(entries.length >= 5, `DECISIONS.md has ${entries.length} entries`);
  });

  test("C-004 C-005 C-006 README.md covers the architecture, how to run the tests and known limitations", () => {
    assert.ok(existsSync(resolve(ROOT, "README.md")), "README.md is missing");
    const text = read("README.md");
    assert.match(text, /architecture/i, "README.md does not cover the architecture");
    assert.match(text, /(run|running)[^\n]{0,80}tests?|tests?[^\n]{0,80}(npm|make|run)/i, "README.md does not say how to run the tests");
    assert.match(text, /limitation/i, "README.md does not list known limitations");
  });

  test("C-007 C-008 C-009 HARNESS.md describes the agent setup and every repo path it names is in the repo", () => {
    assert.ok(existsSync(resolve(ROOT, "HARNESS.md")), "HARNESS.md is missing");
    const text = read("HARNESS.md");
    assert.match(text, /agent/i, "HARNESS.md does not describe the agent setup");
    const paths = [...text.matchAll(/`([^`\s]+)`/g)]
      .map((m) => (m[1] ?? "").replace(/:\d+$/, "").replace(/\/$/, ""))
      .filter((p) => !p.startsWith("..") && !p.startsWith("/") && !p.startsWith("~") && !p.startsWith("-") && !p.includes("://"))
      .filter((p) => !/[<>*{}$|=]/.test(p))
      .filter((p) => (p.includes("/") ? existsSync(resolve(ROOT, p.split("/")[0] ?? "")) : /\.(md|sh|py|json|ts|js|yml|yaml|toml)$/.test(p)))
      .filter((p) => !/^(test-results|node_modules|transcripts)(\/|$)/.test(p));
    assert.ok(paths.length > 0, "HARNESS.md names no harness file paths");
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    const present = (p: string): boolean =>
      existsSync(resolve(ROOT, p)) || tracked.some((f) => f === p || f.endsWith(`/${p}`) || f.startsWith(`${p}/`) || f.includes(`/${p}/`));
    const missing = [...new Set(paths)].filter((p) => !present(p));
    assert.deepEqual(missing, [], `HARNESS.md names paths that are not in the repo: ${missing.join(", ")}`);
  });
});

describe("compose stack", () => {
  test("C-002 C-003 C-015 docker compose up from the repo root needs no other step: no env_file, every variable has a default, health is ok", async () => {
    const text = compose();
    assert.ok(!/^\s*env_file\s*:/m.test(text), "compose uses env_file");
    const bare = [...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+][^}]*)?\}/g)].filter((m) => !m[2] || !/^:?-/.test(m[2])).map((m) => m[0]);
    assert.deepEqual(bare, [], `compose reads variables with no default: ${bare.join(", ")}`);
    assert.ok(!/^\s*-?\s*\$[A-Za-z_]/m.test(text.replace(/\$\{[^}]*\}/g, "")), "compose reads a bare $VAR with no default");
    const res = await api("GET", "/api/health");
    expectOk(res);
    assert.deepEqual(res.json, { status: "ok" });
  });

  test("C-011 compose publishes the API on host port 8080 by default", () => {
    const text = compose();
    assert.match(text, /["']?(\$\{[A-Za-z_][A-Za-z0-9_]*:-8080\}|8080):8080["']?/, "no ports entry maps host 8080 to the app by default");
  });

  test("C-018 database data lives in a named volume, so down -v resets state", () => {
    const text = compose();
    const named = topVolumes(text);
    const mounts = [...text.matchAll(/^\s*-\s*["']?([A-Za-z0-9_.-]+):(\/var\/lib\/(postgresql|mysql)[^\s"']*)/gm)].map((m) => m[1] ?? "");
    assert.ok(mounts.length > 0, "no service mounts a volume at the database data directory");
    for (const m of mounts) assert.ok(named.includes(m), `database volume ${m} is not a named volume`);
  });

  test("C-027 C-029 C-031 C-033 compose sets the spec's defaults: ORDER_HOLD_SECONDS 600, WEBHOOK_RETRY_BASE_SECONDS 2, WEBHOOK_ALLOWED_HOSTS empty", () => {
    const text = compose();
    assert.match(text, /\$\{ORDER_HOLD_SECONDS:-600\}/);
    assert.match(text, /\$\{WEBHOOK_RETRY_BASE_SECONDS:-2\}/);
    assert.match(text, /\$\{WEBHOOK_ALLOWED_HOSTS:-\}/);
  });

  test("C-554 config comes from environment variables in the compose file", () => {
    const app = [...services(compose()).values()].find((s) => s.includes("ORDER_HOLD_SECONDS"));
    assert.ok(app, "no service reads ORDER_HOLD_SECONDS");
    for (const v of ["ORDER_HOLD_SECONDS", "WEBHOOK_RETRY_BASE_SECONDS", "WEBHOOK_ALLOWED_HOSTS"]) {
      assert.match(app, new RegExp(`${v}\\s*[:=]`), `the app service does not set ${v}`);
    }
  });

  test("C-028 C-029 C-322 a pending order holds for ORDER_HOLD_SECONDS (600 by default)", async () => {
    const hold = Number(process.env.ORDER_HOLD_SECONDS || 600);
    const w = await world();
    const before = Date.now();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const after = Date.now();
    assert.equal(o.order.status, "pending");
    const exp = Date.parse(o.order.expires_at ?? "");
    assert.ok(!Number.isNaN(exp), `expires_at ${String(o.order.expires_at)}`);
    assert.ok(exp >= before + hold * 1000 - 5000 && exp <= after + hold * 1000 + 5000, `expires_at is ${Math.round((exp - after) / 1000)} s ahead, expected ${hold}`);
  });
});

describe("repository hygiene", () => {
  test("C-553 no hardcoded credentials in tracked files", () => {
    const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .filter((f) => !/^(tests|gates|docs|transcripts|antigravity|\.claude)\//.test(f))
      .filter((f) => !/\.(md|lock|png|jpe?g|gif|ico)$/.test(f) && f !== "package-lock.json");
    const patterns: [string, RegExp][] = [
      ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
      ["AWS access key", /AKIA[0-9A-Z]{16}/],
      ["literal POSTGRES_PASSWORD", /POSTGRES_PASSWORD\s*[:=]\s*["']?[^\s"'$]/],
      ["literal password", /(password|passwd|pwd|secret|api_?key|token)["']?\s*[:=]\s*["'][^"'\s$]{6,}["']/i],
      ["credentials in a URL", /\b(postgres(ql)?|mysql|redis|amqp):\/\/[^:\s/]+:[^@\s$]{3,}@/],
    ];
    const hits: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(resolve(ROOT, f), "utf8");
      } catch {
        continue;
      }
      for (const [what, re] of patterns) {
        const m = re.exec(text);
        if (m) hits.push(`${f}: ${what}: ${m[0].slice(0, 80)}`);
      }
    }
    assert.deepEqual(hits, [], hits.join("\n"));
  });
});
