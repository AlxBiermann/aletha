import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const DIR = import.meta.dirname;
export const environment = resolve(DIR, process.env.UV_PROJECT_ENVIRONMENT ?? ".venv");
const python = join(environment, "bin/python");
export const install = "uv sync --frozen --no-install-workspace --no-build";

export function installed() {
  return existsSync(python) && existsSync(join(environment, "bin/uvicorn"));
}

/** Read the complete ready line, not a guessed port or a partial chunk of stderr. */
function ready(child) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stderr });
    const log = [];
    lines.on("line", (line) => {
      log.push(line);
      const match = /Uvicorn running on (http:\/\/127\.0\.0\.1:[1-9]\d*) /.exec(line);
      if (match) resolve(match[1]);
    });
    child.once("error", reject);
    child.once("close", () => reject(new Error(`uvicorn stopped before ready: ${log.join("\n")}`)));
  });
}

async function check(origin, path, type, expected) {
  const response = await fetch(origin + path, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.text();
  const contentType = response.headers.get("content-type")?.split(";")[0];
  if (response.status !== 200 || contentType !== type || !expected.test(body)) {
    throw new Error(
      `GET ${path}: expected 200 ${type} matching ${expected}, got ${response.status} ${contentType}: ${body}`,
    );
  }
  console.log(`GET ${path}: ${response.status} ${contentType}${path === "/" ? "" : ` ${body}`}`);
}

/** One worker, no reloader or wrapper process. Also used for the browser checks. */
export async function smoke(visit) {
  if (!installed())
    throw new Error(`fixture not installed; run ${install} in fixtures/reference/python-web`);
  const args = [
    "-B",
    "-m",
    "uvicorn",
    "reference_app.web:app",
    "--host",
    "127.0.0.1",
    "--port",
    "0",
    "--workers",
    "1",
    "--no-use-colors",
    "--no-access-log",
  ];
  const child = spawn(python, args, { cwd: DIR, stdio: ["ignore", "ignore", "pipe"] });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const stop = () => child.kill("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const timeout = setTimeout(() => child.kill("SIGKILL"), 30000);
  try {
    const origin = await ready(child);
    clearTimeout(timeout);
    await check(origin, "/", "text/html", /<title>Aletha reference app<\/title>/);
    await check(origin, "/api/health", "application/json", /^\{"ok":true\}$/);
    if (visit) await visit(origin);
    if (child.killed || child.exitCode !== null || child.signalCode !== null) {
      throw new Error("uvicorn ended unexpectedly");
    }
  } finally {
    clearTimeout(timeout);
    stop();
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    await closed;
    clearTimeout(force);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) {
  try {
    await smoke();
    console.log("smoke ok: python-web");
  } catch (error) {
    console.error(`smoke failed: python-web: ${error.message}`);
    process.exitCode = 1;
  }
}
