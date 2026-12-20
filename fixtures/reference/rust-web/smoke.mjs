import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const DIR = import.meta.dirname;
/** Cargo's build folder: `CARGO_TARGET_DIR`, relative to this folder, or `target`. */
export const target = resolve(DIR, process.env.CARGO_TARGET_DIR ?? "target");
export const build = "cargo build --locked";
/** `cargo run` replaces its own process with the app's, so the child is the server itself. */
const RUN = ["run", "--locked", "--quiet", "-p", "reference-web"];

export function built() {
  return existsSync(join(target, "debug/reference-web"));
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

/** The built app through `cargo run`, which rebuilds what changed first. Also used for the browser checks. */
export async function smoke(visit) {
  if (!built()) throw new Error(`fixture not built; run ${build} in fixtures/reference/rust-web`);
  const child = spawn("cargo", RUN, { cwd: DIR, stdio: ["ignore", "pipe", "pipe"] });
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
    console.log("smoke ok: rust-web");
  } catch (error) {
    console.error(`smoke failed: rust-web: ${error.message}`);
    process.exitCode = 1;
  }
}
