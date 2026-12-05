interface TestEventData {
  name?: string;
  nesting?: number;
  file?: string;
  details?: { error?: unknown; type?: string };
  skip?: string | boolean;
}

interface TestEvent {
  type: string;
  data: TestEventData;
}

function firstLine(err: unknown): string {
  const parts: string[] = [];
  let e: unknown = err;
  for (let i = 0; i < 6 && e !== undefined && e !== null; i++) {
    const msg = e instanceof Error ? e.message || ((e as { code?: string }).code ?? e.name) : typeof e === "string" ? e : JSON.stringify(e);
    const line = (msg.split("\n").find((l) => l.trim()) ?? "").trim();
    if (line && !parts.includes(line)) parts.push(line);
    e = e instanceof Error ? e.cause : undefined;
  }
  return parts.slice(-2).join(": ").slice(0, 400);
}

export default async function* oneLine(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  let pass = 0;
  let fail = 0;
  let skip = 0;
  for await (const ev of source) {
    if (ev.data.details?.type === "suite") continue;
    if (ev.type === "test:pass") {
      if (ev.data.skip) skip++;
      else pass++;
    } else if (ev.type === "test:fail") {
      fail++;
      yield `FAIL ${ev.data.name ?? "?"} | ${firstLine(ev.data.details?.error)}\n`;
    }
  }
  yield `conformance: ${pass} passed, ${fail} failed, ${skip} skipped (detail in test-results/junit.xml)\n`;
}
