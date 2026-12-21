import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const DIR = import.meta.dirname;
export const install = "composer install --no-scripts";
const RUN = ["-S", "127.0.0.1:0", "-t", "public"];

export function installed() {
  return existsSync(join(DIR, "vendor/autoload.php"));
}

/** Read the port PHP took from its complete start line, not a guessed port or a partial chunk. */
function ready(child) {
  return new Promise((resolve, reject) => {
    const log = [];
    createInterface({ input: child.stdout }).on("line", (line) => log.push(line));
    createInterface({ input: child.stderr }).on("line", (line) => {
      log.push(line);
      const match = / Development Server \((http:\/\/127\.0\.0\.1:[1-9]\d*)\) started$/.exec(line);
      if (match) resolve(match[1]);
    });
    child.once("error", (error) =>
      reject(error.code === "ENOENT" ? new Error("php unavailable; install PHP 8.5") : error),
    );
    child.once("close", () => reject(new Error(`server stopped before ready: ${log.join("\n")}`)));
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

/** The app on PHP's built-in server, one process. Also used for the browser checks. */
export async function smoke(visit) {
  if (!installed()) {
    throw new Error(`fixture not installed; run ${install} in fixtures/reference/php-web`);
  }
  const child = spawn("php", RUN, { cwd: DIR, stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const stop = () => child.kill("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const timeout = setTimeout(() => child.kill("SIGKILL"), 60000);
  try {
    const origin = await ready(child);
    clearTimeout(timeout);
    await check(origin, "/", "text/html", /<title>Aletha reference app<\/title>/);
    await check(origin, "/api/health", "application/json", /^\{"ok":true\}$/);
    if (visit) await visit(origin);
    if (child.killed || child.exitCode !== null || child.signalCode !== null) {
      throw new Error("server ended unexpectedly");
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
    console.log("smoke ok: php-web");
  } catch (error) {
    console.error(`smoke failed: php-web: ${error.message}`);
    process.exitCode = 1;
  }
}
