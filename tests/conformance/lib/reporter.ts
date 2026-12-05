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
  let e: unknown = err;
  while (e instanceof Error && e.cause instanceof Error) e = e.cause;
  const msg = e instanceof Error ? e.message : String(e);
  return (msg.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 400);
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
