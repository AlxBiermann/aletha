import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

const DIR = import.meta.dirname;
export const install = "go mod download";
const RUN = ["run", "-mod=readonly", "./cmd/web", "-addr", "127.0.0.1:0"];

/** The line `go version` prints, or null when Go does not run. */
export function toolchain() {
  const { status, stdout } = spawnSync("go", ["version"], { cwd: DIR, encoding: "utf8" });
  return status === 0 ? stdout.trim() : null;
}

/** Read the complete ready line, not a guessed port or a partial chunk of stdout. */
function ready(child) {
  return new Promise((resolve, reject) => {
    const log = [];
    createInterface({ input: child.stderr }).on("line", (line) => log.push(line));
    createInterface({ input: child.stdout }).on("line", (line) => {
      log.push(line);
      const match = /^reference-web listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)$/.exec(line);
      if (match) resolve(match[1]);
    });
    child.once("error", reject);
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

/**
 * The app through `go run`, which builds it first. Also used for the browser checks. `go run`
 * starts the server as a child and does not pass SIGTERM on, so both run in a process group of
 * their own and are signalled together; `close` comes once neither holds the output any more.
 */
export async function smoke(visit) {
  if (toolchain() === null) {
    throw new Error(`go unavailable; install Go and run ${install} in fixtures/reference/go-web`);
  }
  const child = spawn("go", RUN, { cwd: DIR, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let ended = false;
  const closed = new Promise((resolve) => {
    child.once("close", () => {
      ended = true;
      resolve();
    });
  });
  const signal = (name) => {
    if (!ended && child.pid !== undefined) process.kill(-child.pid, name);
  };
  const stop = () => signal("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const timeout = setTimeout(() => signal("SIGKILL"), 60000);
  try {
    const origin = await ready(child);
    clearTimeout(timeout);
    await check(origin, "/", "text/html", /<title>Aletha reference app<\/title>/);
    await check(origin, "/api/health", "application/json", /^\{"ok":true\}$/);
    if (visit) await visit(origin);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("server ended unexpectedly");
    }
  } finally {
    clearTimeout(timeout);
    stop();
    const force = setTimeout(() => signal("SIGKILL"), 5000);
    await closed;
    clearTimeout(force);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) {
  try {
    await smoke();
    console.log("smoke ok: go-web");
  } catch (error) {
    console.error(`smoke failed: go-web: ${error.message}`);
    process.exitCode = 1;
  }
}
