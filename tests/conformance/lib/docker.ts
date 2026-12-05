import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { BASE_URL } from "./http.ts";

const run = promisify(execFile);

export interface Stack {
  project: string;
  workdir: string;
}

export async function findStack(): Promise<Stack | null> {
  const port = new URL(BASE_URL).port || "80";
  try {
    const { stdout } = await run("docker", [
      "ps",
      "--filter",
      `publish=${port}`,
      "--format",
      '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}',
    ]);
    const line = stdout.split("\n").find((l) => l.trim());
    if (!line) return null;
    const [project, workdir] = line.split("\t");
    return project ? { project, workdir: workdir ?? process.cwd() } : null;
  } catch {
    return null;
  }
}

export async function compose(stack: Stack, args: string[], timeoutMs = 300_000): Promise<string> {
  const { stdout } = await run("docker", ["compose", "-p", stack.project, ...args], {
    cwd: stack.workdir,
    timeout: timeoutMs,
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout;
}

export async function appLogs(stack: Stack): Promise<string> {
  const { stdout, stderr } = await run("docker", ["compose", "-p", stack.project, "logs", "--no-color", "app"], {
    cwd: stack.workdir,
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout + stderr;
}

export async function dbDump(stack: Stack): Promise<string> {
  return compose(stack, ["exec", "-T", "db", "pg_dump", "-U", "gatehouse", "--data-only", "gatehouse"]);
}

export const DOCKER_SKIP = "needs the docker CLI and the compose stack that publishes the base URL's port";
