import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "../../../scripts/owns_check.py");

function landCheck(lane: string, owns: string, changed: string[]): { status: number | null; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), "owns-check-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: dir });
  try {
    git("init", "-q", "-b", "main");
    mkdirSync(join(dir, "tasks"));
    writeFileSync(join(dir, "tasks", `${lane}.md`), `# ${lane}\n- Owns: ${owns}\n`);
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", `lane-${lane}`);
    for (const path of changed) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), "x\n");
    }
    git("add", ".");
    git("commit", "-q", "-m", "change");
    const res = spawnSync("python3", [SCRIPT, lane, "main"], { cwd: dir, encoding: "utf8" });
    return { status: res.status, stderr: res.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a second test-writer lane may land conformance tests and clause changes it owns", () => {
  const res = landCheck("testwritersec", "`tests/conformance/tenancy/` `docs/spec/clauses.json`", [
    "tests/conformance/tenancy/orgs.test.ts",
    "docs/spec/clauses.json",
  ]);
  assert.equal(res.status, 0, res.stderr);
});

test("a builder lane may not change conformance tests or the spec even when its Owns line names them", () => {
  const res = landCheck("orders", "`src/modules/orders/` `tests/conformance/` `docs/spec/`", [
    "tests/conformance/orders.test.ts",
    "docs/spec/SPEC.md",
  ]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /only the testwriter lane changes conformance tests/);
  assert.match(res.stderr, /only intake or the testwriter changes docs\/spec\//);
});

test("a lane may not change paths outside its Owns line", () => {
  const res = landCheck("money", "`src/modules/money/`", ["src/modules/orders/index.ts"]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not in this lane's Owns/);
});
