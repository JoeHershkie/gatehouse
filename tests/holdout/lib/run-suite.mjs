import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from 'node:test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const suiteDir = path.resolve(__dirname, '..');
const outFile = process.argv[2] || path.resolve(process.cwd(), 'docs/audit/holdout.md');

const files = fs
  .readdirSync(suiteDir)
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()
  .map((f) => path.join(suiteDir, f));

let passed = 0;
let failed = 0;
let skipped = 0;
const failingClauses = new Set();

function extractClauseId(name) {
  const m = /^(C-\d+)\b/.exec(String(name || '').trim());
  return m ? m[1] : null;
}

const stream = run({
  files,
  concurrency: true,
});

for await (const event of stream) {
  if (event.type === 'test:pass') {
    const d = event.data;
    if (d.nesting !== 0) continue;
    if (d.skip !== undefined || d.todo !== undefined) {
      skipped += 1;
    } else {
      passed += 1;
    }
  } else if (event.type === 'test:fail') {
    const d = event.data;
    if (d.nesting !== 0) continue;
    failed += 1;
    const cid = extractClauseId(d.name);
    if (cid) failingClauses.add(cid);
  }
}

const sortedFailing = [...failingClauses].sort((a, b) => {
  const na = Number(a.replace('C-', ''));
  const nb = Number(b.replace('C-', ''));
  return na - nb;
});

const lines = [
  '# Holdout results',
  '',
  `- Pass: ${passed}`,
  `- Fail: ${failed}`,
  `- Skip: ${skipped}`,
  '',
  '## Failing clauses',
  '',
];

if (sortedFailing.length === 0) {
  lines.push('None');
} else {
  for (const cid of sortedFailing) {
    lines.push(`- ${cid}`);
  }
}
lines.push('');

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, lines.join('\n'), 'utf8');
console.log(`Holdout complete: pass=${passed} fail=${failed} skip=${skipped}`);
