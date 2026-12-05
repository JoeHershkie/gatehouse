import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

const SERVER_ENTRY = join(import.meta.dirname, "..", "..", "..", "src", "server.ts");
const LISTENING = /Server listening at http:\/\/127\.0\.0\.1:(\d+)/;
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;

export const MOST_VERBOSE_LEVEL = "trace";

export interface LoggedServer {
  baseUrl: string;
  output(): string;
  stop(): Promise<string>;
}

function waitForListening(child: ChildProcess, output: () => string): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`server did not start within ${START_TIMEOUT_MS} ms:\n${output()}`)), START_TIMEOUT_MS);
    const check = () => {
      const m = LISTENING.exec(output());
      if (m?.[1]) finish(Number(m[1]));
    };
    const exited = (code: number | null) => finish(new Error(`server exited with ${String(code)} before listening:\n${output()}`));
    function finish(result: number | Error) {
      clearTimeout(timer);
      child.stdout?.off("data", check);
      child.stderr?.off("data", check);
      child.off("exit", exited);
      if (result instanceof Error) reject(result);
      else resolve(result);
    }
    child.stdout?.on("data", check);
    child.stderr?.on("data", check);
    child.once("exit", exited);
    check();
  });
}

/**
 * Runs the real entry point (src/server.ts: the app, its logger and its workers) as a child process at the most
 * verbose log level, and keeps everything it writes to stdout and stderr. The child is the production process, so
 * the captured text is exactly what an operator's log collector would receive.
 */
export async function startLoggedServer(env: Record<string, string>): Promise<LoggedServer> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set: run database tests through scripts/with-db.sh");
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: { ...process.env, DATABASE_URL: databaseUrl, PORT: "0", LOG_LEVEL: MOST_VERBOSE_LEVEL, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let captured = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (captured += chunk));
  child.stderr.on("data", (chunk: string) => (captured += chunk));
  const output = () => captured;

  let port: number;
  try {
    port = await waitForListening(child, output);
  } catch (err) {
    child.kill("SIGKILL");
    throw err;
  }

  let stopped: Promise<string> | null = null;
  const stop = (): Promise<string> => {
    stopped ??= (async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
        await exit;
        clearTimeout(timer);
      }
      return captured;
    })();
    return stopped;
  };
  return { baseUrl: `http://127.0.0.1:${port}`, output, stop };
}
