import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "../../../scripts/docs_check.py");

const REQUIRED: Record<string, string> = {
  "README.md": "## Run it\n## Architecture\n## Testing\n## Known limitations\n## Security\n## How this was built\n",
  "HARNESS.md": "## Agent setup\n## Where the harness files live\n",
  "DECISIONS.md": "",
  "docs/ARCHITECTURE.md": "```mermaid\n```\n## Components\n## Data model\n## Request flow\n## Trade-offs\n",
  "docs/SECURITY.md": "## Threat model\n## Controls\n",
  "docs/LOAD.md": "## Method\n## Results\n",
  "docs/SPEC-CHANGES.md": "",
  "docs/adr/README.md": "",
};

function strictCheck(extra: Record<string, string>): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "docs-check-"));
  try {
    for (const [path, text] of Object.entries({ ...REQUIRED, ...extra })) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const res = spawnSync("python3", [SCRIPT], { cwd: dir, encoding: "utf8", env: { ...process.env, DOCS_STRICT: "1" } });
    return { status: res.status, out: res.stdout + res.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("an outside audit report that names paths in the auditor's own clone does not fail the freeze", () => {
  const res = strictCheck({ "docs/audit/gemini-1.md": "Finding in `app/src/modules/door/csv.ts`, see [x](../../nowhere.md). TODO for the lane.\n" });
  assert.equal(res.status, 0, res.out);
});

test("a judge-facing doc that names a missing path still fails the freeze", () => {
  const res = strictCheck({ "docs/SECURITY.md": "## Threat model\n## Controls\nSee `src/nowhere.ts`.\n" });
  assert.equal(res.status, 1);
  assert.match(res.out, /names src\/nowhere\.ts, which does not exist/);
});
