import { test } from "node:test";
import assert from "node:assert/strict";
import { ESLint, Linter } from "eslint";
import tseslint from "typescript-eslint";

async function blocked(file: string, source: string): Promise<boolean> {
  const config = (await new ESLint().calculateConfigForFile(file)) as { rules?: Record<string, Linter.RuleEntry> };
  const rule = config.rules?.["no-restricted-imports"];
  assert.ok(rule, `${file} has no import rule`);
  const messages = new Linter({ configType: "flat" }).verify(
    source,
    [{ files: ["**/*.ts"], languageOptions: { parser: tseslint.parser }, rules: { "no-restricted-imports": rule } }],
    file,
  );
  return messages.some((m) => m.ruleId === "no-restricted-imports");
}

const cases: [string, string, boolean][] = [
  ["src/modules/events/probe.ts", 'import { x } from "../orders/create.ts";', true],
  ["src/modules/events/probe.ts", 'import { x } from "../../app.ts";', true],
  ["src/modules/door/probe.ts", 'import { x } from "../money/refunds.ts";', true],
  ["src/modules/events/probe.ts", 'import { serializeTicket } from "../../shared/serialize.ts";', true],
  ["src/shared/probe.ts", 'import { x } from "../modules/orders/create.ts";', true],
  ["src/shared/probe.ts", 'import { serializeTicket } from "./serialize.ts";', true],
  ["src/app.ts", 'import { serializeTicket } from "./shared/serialize.ts";', true],
  ["src/modules/events/probe.ts", 'import { x } from "./routes.ts";', false],
  ["src/modules/events/probe.ts", 'import { x } from "../../shared/access.ts";', false],
  ["src/modules/orders/probe.ts", 'import { x } from "../seats/hold.ts";', false],
  ["src/modules/door/probe.ts", 'import { serializeTicket } from "../../shared/serialize.ts";', false],
];

for (const [file, source, want] of cases) {
  test(`${file}: ${source} is ${want ? "refused" : "allowed"} by the import boundaries`, async () => {
    assert.equal(await blocked(file, source), want);
  });
}
